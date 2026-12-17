"""Where a rider was in the race at a moment: the Python twin of the web app's tagContextAt.

Uses the position / gap / group stored on each passing (computed at import by packages/core).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class Passing:
    lap_number: int
    at_ms: float
    position: int | None
    gap_to_leader_ms: int | None
    group_number: int | None


@dataclass(frozen=True)
class TagContext:
    lap_number: int | None = None
    position_at_capture: int | None = None
    gap_to_leader_ms: int | None = None
    group_number: int | None = None


NO_CONTEXT = TagContext()


def context_at(
    passings: list[Passing], at_ms: float | None, start_ms: float | None, final_lap: int | None
) -> TagContext:
    """Lap in progress plus position / gap / group at the last line. Unknown before the start,
    after the finish, or without times."""
    if at_ms is None or not passings:
        return NO_CONTEXT
    if start_ms is not None and at_ms < start_ms:
        return NO_CONTEXT
    done = sorted((p for p in passings if p.at_ms <= at_ms), key=lambda p: p.lap_number)
    last = done[-1] if done else None
    completed = last.lap_number if last else 0
    if final_lap is not None and completed >= final_lap:
        return NO_CONTEXT
    return TagContext(
        lap_number=completed + 1,
        position_at_capture=last.position if last else None,
        gap_to_leader_ms=last.gap_to_leader_ms if last else None,
        group_number=last.group_number if last else None,
    )


def choose_race(candidates: Sequence[tuple[str, float | None]], at_ms: float | None) -> str:
    """Of (race_id, start_ms) candidates sharing a plate, the race most recently started at
    ``at_ms``; otherwise the first."""
    if at_ms is not None and len(candidates) > 1:
        started = [(s, r) for r, s in candidates if s is not None and s <= at_ms]
        if started:
            return max(started)[1]
    return candidates[0][0]
