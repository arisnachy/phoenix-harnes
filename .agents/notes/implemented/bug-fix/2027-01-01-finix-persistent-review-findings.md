# Agent Note: keep unresolved Finix review findings through quiet cycles

Status: implemented

English | [中文](2027-01-01-finix-persistent-review-findings.zh.md)

## Problem

The resident rotates recently surfaced review proposals to avoid noise. The home feed previously projected only the latest observation, so an unresolved dependency investigation disappeared on the next finding or quiet cycle even though the actual atlas still showed the problem. An owner who was away could miss it.

## Decision

Rank actual unresolved capability metadata once within each resident cycle, keeping the existing priority and exclusion rules for new actions. Retain at most four previously surfaced review revisions with their original observation times. Reconfirm each revision against the current atlas and remove it when evidence changes or the issue resolves. Recover the latest valid review set after restart, including older quiet legacy summaries whose recent history contains a verified proposal. A gap longer than the notice rotation window does not reset a still-current finding. Validate persisted counts, revisions, dates and permissions through the existing strict parser; malformed, duplicate, oversized, future or unauthorized entries cannot become review notices. The home feed projects these bounded findings even during a quiet cycle, preserves the existing exact item id and material revision acknowledgement contract, and uses the pair as the React key. Distinct capability titles and limited multi-line descriptions make concurrent findings legible on narrow displays. The status tool exposes the same verified aggregates; the task-center and Finix panel summarize only the bounded pending count without generating a new initiative, and the ordinary quiet-turn prompt does not repeat old alerts.

## Alternatives considered

Showing every historic proposal would present stale errors as current and repeat resolved issues. Emitting a new notification on every audit would waste attention. Keeping a small, exact, revalidated set uses the durable resident history and existing receipt store without additional tasks, models, permissions, or automatic changes.

## Consequences

A review remains visible while the exact evidence is unresolved; acknowledging one revision persists through cold reload and does not hide another. Genuine repair or changed evidence retires the old revision on the next audit. Restoring older software still reads the same base observation fields. This is a review surface, not an autonomous repair or evidence of production changes; existing resource, inventory, and calendar signals remain unchanged.

## Testing

Reproduced disappearance with two real synthetic atlas dependency failures and a subsequent quiet observation, then reproduced loss after a pause longer than two hours. Test the exact original timestamps, cold scheduler status projection, two independent acknowledgements, legacy migration, removal when dependencies recover, bounded four-entry state, forged/future/duplicate/oversized records and hidden-field rejection. Client tests cover distinct React keys and exact revision dismissal. The actual HeroAttentionList component was rendered in isolated Chromium at desktop and 390px mobile width using fictitious records. Both had zero browser errors, no horizontal overflow, readable wrapped detail, and removing one left the other intact; this is not an installed Android screenshot. Relevant 204 functional tests across 33 suites pass, with the final shared Host/client contracts checked separately.
