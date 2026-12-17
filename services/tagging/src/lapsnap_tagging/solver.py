"""Timing solver: camera clock offset and photo-spot lag from plate reads.

A camera's clock is wrong by an unknown offset (drift, a wrong time zone, never set). The
photographer stands somewhere on the lap, so a rider passes them a fraction ``f`` of their lap
time after crossing the timing line. For a photo of rider k on lap L:

    base_ms + offset  ==  line[k][L-1] + f * (line[k][L] - line[k][L-1])

where ``line[k][0]`` is the race start and ``base_ms`` is the camera time read as event-local
wall-clock time. The lap L is unknown, so this is a voting problem: every (photo, lap, f) gives a
candidate offset; the true (offset, f) is the one most photos agree on. Wrong-lap candidates
shift by one lap time, which differs between riders, so they do not pile up as tightly.

The offset is shared by every photo from one camera body; ``f`` is solved per race (the
photographer may move between races). Plate reads carry a weight (OCR confidence); misreads
become outliers and drop out of the robust refit.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np
import numpy.typing as npt

FloatArray = npt.NDArray[np.float64]

# Plate reads more than this far from the model are outliers.
DEFAULT_TOLERANCE_MS = 20_000
# Camera clocks can be off by a time-zone mistake; search ±14 h.
MAX_OFFSET_MS = 14 * 3_600_000
# Spot-lag grid resolution (fraction of a lap).
LAG_STEP = 0.01
# Narrowest final inlier band (camera time resolution, rider speed variation at the spot).
MIN_BAND_MS = 5_000
# Fewer agreeing reads than this is not evidence enough to move a clock.
MIN_INLIERS = 3


@dataclass(frozen=True)
class RiderTiming:
    """One rider's absolute timing-line crossings."""

    participant_id: str
    race_id: str
    start_ms: float | None
    # line_ms[i] = crossing at the end of lap i+1, in lap order.
    line_ms: tuple[float, ...]

    def lap_windows(self) -> list[tuple[int, float, float]]:
        """(lap number, lap start ms, lap end ms) for every lap with known bounds."""
        bounds = ([self.start_ms] if self.start_ms is not None else []) + list(self.line_ms)
        first_lap = 1 if self.start_ms is not None else 2
        return [
            (first_lap + i, bounds[i], bounds[i + 1])
            for i in range(len(bounds) - 1)
            if bounds[i + 1] > bounds[i]
        ]


@dataclass(frozen=True)
class Observation:
    """A photo with a plate read matched to a rider."""

    photo_id: str
    base_ms: float
    participant_id: str
    weight: float = 1.0


@dataclass
class Solution:
    offset_ms: float
    spot_lag: dict[str, float]  # race_id -> fraction of a lap
    inliers: list[tuple[Observation, int]]  # observation and the lap it was matched to
    residual_ms: float
    outliers: list[Observation] = field(default_factory=lambda: [])

    @property
    def n_matches(self) -> int:
        return len(self.inliers)


@dataclass(frozen=True)
class _Candidates:
    """Per race: for each observation-lap pair, lap start, lap length, base time, weight."""

    obs_index: npt.NDArray[np.int64]
    lap: npt.NDArray[np.int64]
    lap_start: FloatArray
    lap_len: FloatArray
    base: FloatArray
    weight: FloatArray


def _candidates(
    observations: list[Observation], riders: dict[str, RiderTiming]
) -> dict[str, _Candidates]:
    rows: dict[str, list[tuple[int, int, float, float, float, float]]] = defaultdict(list)
    for i, obs in enumerate(observations):
        rider = riders.get(obs.participant_id)
        if rider is None:
            continue
        for lap, start, end in rider.lap_windows():
            rows[rider.race_id].append((i, lap, start, end - start, obs.base_ms, obs.weight))
    out: dict[str, _Candidates] = {}
    for race_id, r in rows.items():
        a = np.array(r, dtype=np.float64)
        out[race_id] = _Candidates(
            obs_index=a[:, 0].astype(np.int64),
            lap=a[:, 1].astype(np.int64),
            lap_start=a[:, 2],
            lap_len=a[:, 3],
            base=a[:, 4],
            weight=a[:, 5],
        )
    return out


def _vote(
    cands: dict[str, _Candidates], lags: FloatArray, tolerance_ms: float
) -> tuple[FloatArray, FloatArray]:
    """Score every offset bin: sum over races of the best lag's weighted votes.

    Each observation votes at most once per (race, lag) so one photo can't win on its own by
    matching several laps.
    """
    bin_ms = tolerance_ms / 2
    n_bins = int(2 * MAX_OFFSET_MS / bin_ms) + 1
    edges: FloatArray = -MAX_OFFSET_MS + bin_ms * np.arange(n_bins, dtype=np.float64)
    total = np.zeros(n_bins)
    window = 3  # bins: ±1 bin ≈ ±tolerance
    for c in cands.values():
        best = np.zeros(n_bins)
        for f in lags:
            offsets = c.lap_start + f * c.lap_len - c.base
            idx = np.round((offsets + MAX_OFFSET_MS) / bin_ms).astype(np.int64)
            ok = (idx >= 0) & (idx < n_bins)
            # One vote per observation per bin.
            key = np.unique(np.stack([c.obs_index[ok], idx[ok]]), axis=1)
            w = np.zeros(n_bins)
            weights = np.zeros(int(c.obs_index.max()) + 1)
            weights[c.obs_index] = c.weight
            np.add.at(w, key[1], weights[key[0]])
            smoothed = np.convolve(w, np.ones(window), mode="same")
            best = np.maximum(best, smoothed)
        total += best
    return edges, total


def _assign(
    cands: dict[str, _Candidates], offset: float, spot_lag: dict[str, float]
) -> dict[int, tuple[str, int, float]]:
    """Each observation's nearest (race, candidate row, residual) under the model."""
    best: dict[int, tuple[str, int, float]] = {}
    for race_id, c in cands.items():
        resid = c.lap_start + spot_lag[race_id] * c.lap_len - (c.base + offset)
        for j in range(len(resid)):
            i = int(c.obs_index[j])
            if i not in best or abs(resid[j]) < abs(best[i][2]):
                best[i] = (race_id, j, float(resid[j]))
    return best


def _best_lags(
    cands: dict[str, _Candidates], offset: float, tolerance_ms: float
) -> dict[str, float]:
    """Per race, the lag on the fine grid with the most weighted reads within tolerance."""
    lags = np.arange(0.0, 1.0, LAG_STEP)
    out: dict[str, float] = {}
    for race_id, c in cands.items():
        resid = (
            c.lap_start[None, :] + lags[:, None] * c.lap_len[None, :] - (c.base + offset)[None, :]
        )
        score = ((np.abs(resid) <= tolerance_ms) * c.weight[None, :]).sum(axis=1)
        out[race_id] = float(lags[int(np.argmax(score))])
    return out


def _least_squares(
    cands: dict[str, _Candidates], assigned: dict[int, tuple[str, int, float]], keep: set[int]
) -> tuple[float, dict[str, float]]:
    """Weighted least squares for the shared offset and each race's lag.

    For a read assigned to a lap: base + offset = lap_start + lag * lap_len, i.e.
    lap_start - base = offset - lag * lap_len, linear in (offset, lag_race).
    """
    races = sorted({assigned[i][0] for i in keep})
    col = {r: k + 1 for k, r in enumerate(races)}
    a = np.zeros((len(keep), len(races) + 1))
    y = np.zeros(len(keep))
    w = np.zeros(len(keep))
    for row, i in enumerate(sorted(keep)):
        race_id, j, _ = assigned[i]
        c = cands[race_id]
        a[row, 0] = 1.0
        a[row, col[race_id]] = -c.lap_len[j]
        y[row] = c.lap_start[j] - c.base[j]
        w[row] = np.sqrt(c.weight[j])
    x, *_ = np.linalg.lstsq(a * w[:, None], y * w, rcond=None)
    return float(x[0]), {r: float(np.clip(x[col[r]], 0.0, 0.999)) for r in races}


def solve_camera(
    observations: list[Observation],
    riders: dict[str, RiderTiming],
    tolerance_ms: float = DEFAULT_TOLERANCE_MS,
) -> Solution | None:
    """Solve one camera's clock offset and per-race spot lag, or None without enough agreement."""
    cands = _candidates(observations, riders)
    if not cands:
        return None
    coarse = np.arange(0.0, 1.0, 0.05)
    edges, score = _vote(cands, coarse, tolerance_ms)
    offset = float(edges[int(np.argmax(score))])

    # The vote gets every read onto the right lap; offset and lag trade off against each other
    # (only riders' different lap times separate them), so refine them jointly by least squares.
    spot_lag = _best_lags(cands, offset, tolerance_ms)
    for _ in range(6):
        assigned = _assign(cands, offset, spot_lag)
        keep = {i for i, (_, _, r) in assigned.items() if abs(r) <= tolerance_ms}
        if len(keep) < MIN_INLIERS:
            return None
        offset, fitted = _least_squares(cands, assigned, keep)
        spot_lag = {r: fitted.get(r, f) for r, f in spot_lag.items()}

    assigned = _assign(cands, offset, spot_lag)
    # Final inliers within 4 robust standard deviations of the fit (clamped): misread plates
    # often belong to a rider who really was nearby, so a tight band matters.
    fit = np.array([abs(r) for _, _, r in assigned.values() if abs(r) <= tolerance_ms])
    band = float(np.clip(4 * 1.4826 * np.median(fit), MIN_BAND_MS, tolerance_ms))
    inliers = [
        (observations[i], int(cands[race_id].lap[j]))
        for i, (race_id, j, r) in sorted(assigned.items())
        if abs(r) <= band
    ]
    if len(inliers) < MIN_INLIERS:
        return None
    residuals = [abs(r) for _, _, r in assigned.values() if abs(r) <= band]
    inlier_ids = {id(o) for o, _ in inliers}
    # Only races with agreeing reads have a meaningful spot lag.
    inlier_races = {riders[o.participant_id].race_id for o, _ in inliers}
    spot_lag = {r: f for r, f in spot_lag.items() if r in inlier_races}
    return Solution(
        offset_ms=round(offset),
        spot_lag=spot_lag,
        inliers=inliers,
        residual_ms=float(np.median(residuals)),
        outliers=[o for o in observations if id(o) not in inlier_ids],
    )
