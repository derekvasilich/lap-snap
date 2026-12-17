"""Synthetic races with a known camera clock error and spot lag must be recovered."""

from __future__ import annotations

import random

import pytest

from lapsnap_tagging.solver import MIN_INLIERS, Observation, RiderTiming, solve_camera

START = 1_759_680_000_000.0  # 2025-10-05 16:00 UTC


def make_race(
    race_id: str, n_riders: int, laps: int, lap_ms: float, seed: int, start: float = START
) -> dict[str, RiderTiming]:
    rng = random.Random(seed)
    riders: dict[str, RiderTiming] = {}
    for k in range(n_riders):
        pace = lap_ms * (1 + 0.12 * k / n_riders) * rng.uniform(0.98, 1.02)
        t, lines = start, []
        for _ in range(laps):
            t += pace * rng.uniform(0.97, 1.03)
            lines.append(t)
        riders[f"{race_id}-r{k}"] = RiderTiming(f"{race_id}-r{k}", race_id, start, tuple(lines))
    return riders


def photograph(
    riders: dict[str, RiderTiming],
    lag: float,
    offset_ms: float,
    seed: int,
    share: float = 0.5,
    jitter_ms: float = 2_000,
) -> list[Observation]:
    """Photos of a random share of riders on every lap; camera clock is ``offset_ms`` wrong."""
    rng = random.Random(seed)
    out: list[Observation] = []
    for rider in riders.values():
        for lap, start, end in rider.lap_windows():
            if rng.random() < share:
                true_ms = start + lag * (end - start) + rng.gauss(0, jitter_ms)
                out.append(
                    Observation(
                        f"{rider.participant_id}-L{lap}",
                        true_ms - offset_ms,
                        rider.participant_id,
                        rng.uniform(0.85, 1.0),
                    )
                )
    return out


@pytest.mark.parametrize(
    ("offset_ms", "lag"),
    [
        (0.0, 0.4),
        (63_500.0, 0.15),  # clock a minute fast
        (-3_600_000.0 + 12_000, 0.7),  # set to the wrong time zone, plus drift
        (5 * 3_600_000.0, 0.92),  # set to UTC
    ],
)
def test_recovers_clock_offset_and_spot_lag(offset_ms: float, lag: float) -> None:
    riders = make_race("a", 30, 6, 540_000, seed=1)
    obs = photograph(riders, lag, offset_ms, seed=2)
    solution = solve_camera(obs, riders)
    assert solution is not None
    # One spot: clock and lag partly trade off (only riders' different lap times separate
    # them), so the clock is known to seconds while every photo still lands on the right lap.
    assert solution.offset_ms == pytest.approx(offset_ms, abs=10_000)
    assert solution.spot_lag["a"] == pytest.approx(lag, abs=0.03)
    assert solution.n_matches >= 0.9 * len(obs)
    assert solution.residual_ms < 3_000
    # Every photo is matched to the lap it was really taken on.
    assert all(o.photo_id.endswith(f"-L{lap}") for o, lap in solution.inliers)


def test_misreads_become_outliers() -> None:
    riders = make_race("a", 30, 6, 540_000, seed=3)
    obs = photograph(riders, 0.3, 120_000, seed=4)
    rng = random.Random(5)
    ids = list(riders)
    misreads = [
        Observation(
            f"bad{i}", o.base_ms, rng.choice([r for r in ids if r != o.participant_id]), 0.9
        )
        for i, o in enumerate(rng.sample(obs, len(obs) // 8))
    ]
    solution = solve_camera(obs + misreads, riders)
    assert solution is not None
    assert solution.offset_ms == pytest.approx(120_000, abs=10_000)

    def truly_near(o: Observation) -> float:
        """How far the named rider really was from passing the spot at the photo's moment."""
        true_ms = o.base_ms + 120_000
        return min(
            abs(s + 0.3 * (e - s) - true_ms) for _, s, e in riders[o.participant_id].lap_windows()
        )

    accepted = [o for o, _ in solution.inliers if o.photo_id.startswith("bad")]
    # Timing can only rule out riders who weren't there: a misread naming someone riding right
    # alongside may fit (that's what review is for). Every implausible one is rejected.
    assert all(truly_near(o) < 10_000 for o in accepted)
    rejected = {o.photo_id for o in solution.outliers}
    assert all(m.photo_id in rejected for m in misreads if truly_near(m) > 20_000)
    assert len(accepted) < len(misreads)


def test_spot_lag_per_race_with_one_camera_clock() -> None:
    a = make_race("a", 25, 6, 540_000, seed=6)
    b = make_race("b", 20, 4, 660_000, seed=7, start=START + 3_600_000)
    obs = photograph(a, 0.25, -45_000, seed=8) + photograph(b, 0.8, -45_000, seed=9)
    solution = solve_camera(obs, a | b)
    assert solution is not None
    # Two races with different lap lengths pin the shared clock down tightly.
    assert solution.offset_ms == pytest.approx(-45_000, abs=3_000)
    assert solution.spot_lag["a"] == pytest.approx(0.25, abs=0.01)
    assert solution.spot_lag["b"] == pytest.approx(0.8, abs=0.01)


def test_relative_timing_without_a_start_skips_lap_one() -> None:
    riders = {
        k: RiderTiming(r.participant_id, r.race_id, None, r.line_ms)
        for k, r in make_race("a", 20, 5, 540_000, seed=10).items()
    }
    obs = photograph(riders, 0.5, 30_000, seed=11, share=0.8)
    solution = solve_camera(obs, riders)
    assert solution is not None
    assert solution.offset_ms == pytest.approx(30_000, abs=10_000)
    assert all(lap >= 2 for _, lap in solution.inliers)


def test_not_enough_evidence() -> None:
    riders = make_race("a", 10, 5, 540_000, seed=12)
    assert solve_camera([], riders) is None
    obs = photograph(riders, 0.5, 0, seed=13)[: MIN_INLIERS - 1]
    assert solve_camera(obs, riders) is None
    unknown = [Observation("p", START, "nobody")]
    assert solve_camera(unknown, riders) is None
    # Reads that agree on nothing: one per rider at random times.
    rng = random.Random(14)
    noise = [
        Observation(f"n{i}", START + rng.uniform(0, 4e6), r) for i, r in enumerate(list(riders)[:4])
    ]
    result = solve_camera(noise, riders)
    assert result is None or result.n_matches < MIN_INLIERS + 1
