# Merchant app: availability toggle on the menu page

Date: 2026-12-06
Status: Approved
Branch: `feat/merchant-availability-toggle`

## Intent

The web admin menu page lets staff flip an item between Available and Unavailable with one tap in the list. The merchant Android app only exposes availability inside each item's edit form, so marking an item sold out takes several taps. Port the quick toggle to the merchant Menu Management page.

## Goals

- A switch in every item row on Menu Management that flips `menu_items.is_available`.
- The flip is optimistic: the switch changes immediately, one request in flight per item, and reverts with a visible error if the PATCH fails.
- The list stays consistent with realtime updates and provider invalidation.
- Widget and client tests cover the success, failure/revert and in-flight paths.

## Non-goals

- Matching the web's eye-pill visual. The merchant app uses a switch here (chosen by the user); the form screen already uses a switch.
- A Grab notification call. `menu_items.is_available` changes fire `grabfood_refresh_menu_items`, which appends a `grabfood_menu_refresh` row; the worker performs the refresh. The web's immediate notify is only an accelerator.
- Snooze/restore UI. The merchant app has no snooze feature today.
- Changing the edit form's existing Available switch.

## Constraints

- Writes keep going through `MenuRepository.toggleItemAvailability` → `MenuApiClient.updateMenuItem` → `PATCH /api/admin/menu/items/:id` (admin auth, Zod validation, `revalidateMenuContent`).
- Riverpod only; no new dependencies.
- `flutter analyze` clean; merchant test suite green.

## Approaches considered

1. **Switch in each row (picked).** Reuses the existing unused `AvailabilityToggle`; compact; consistent with the form screen; smallest diff.
2. **Web-style eye pill.** Visually closer to web but wider, needs a new widget and a label in an already busy phone row; rejected.
3. **Form-only toggle.** Already exists; does not give list-level quick access; rejected.

## Design

- `AvailabilityToggle` becomes a `ConsumerStatefulWidget` holding `_value` and `_saving`.
  - `initState` seeds `_value` from `item.isAvailable`; `didUpdateWidget` re-seeds when the incoming item changes and no save is in flight.
  - `onChanged`: ignore while `_saving`; set `_value` optimistically, set `_saving`, call `repo.toggleItemAvailability(item.id, value)`.
  - Success: `ref.invalidate(categoriesWithItemsProvider)`; keep the returned value.
  - Failure: revert `_value`, show the existing danger snackbar (`Failed to update availability: $e`).
  - While `_saving`: the switch is disabled (onChanged null).
  - Semantics: label the switch with the item name and action for screen readers.
- `MenuItemTile` trailing becomes a `Row(mainAxisSize: min)` with `AvailabilityToggle(item: item)` and the existing chevron. Tapping the row still opens the edit form.
- No change to `CategorySection` / `MenuManagementScreen`: the realtime subscription and RefreshIndicator already invalidate the provider.

## Testing

- `availability_toggle_test.dart` (widget):
  - renders the current value;
  - tapping calls `toggleItemAvailability(id, flipped)` once and invalidates the list provider;
  - a failed call reverts the switch and shows the snackbar;
  - the switch is disabled while the call is pending;
  - an external item update (realtime rebuild) updates the switch.
- `menu_item_tile_test.dart`: the tile renders the toggle alongside the chevron and still navigates on tap.
- `menu_api_client_test.dart`: `updateMenuItem(isAvailable:)` sends exactly `{'is_available': ...}`.
- `flutter analyze` and full `flutter test` green.

## Delivery

- Branch `feat/merchant-availability-toggle`, PR into `master`.
- Trello card in **Madkrapow doing** on Bakaris Enterprise with the change summary and PR link.

## Left to the builder

- Exact progress affordance while saving (disabled switch vs small spinner).
- Tooltip / semantics wording.
