import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/providers/supabase_provider.dart';
import '../data/pos_api_client.dart';
import '../data/pos_repository.dart';
import '../models/pos_cart.dart';
import '../models/pos_models.dart';
import '../models/pos_tables.dart';
import 'offline_pos_providers.dart';

final posApiClientProvider = Provider<PosApiClient>((ref) {
  final supabase = ref.watch(supabaseProvider);
  return PosApiClient(supabase);
});

final posRepositoryProvider = Provider<PosRepository>((ref) {
  final supabase = ref.watch(supabaseProvider);
  final apiClient = ref.watch(posApiClientProvider);
  return PosRepository(
    supabase,
    apiClient,
    offlineStore: ref.watch(offlinePosStoreProvider),
  );
});

/// Sellable menu: categories, dishes and the modifier index.
///
/// Auto-disposed so opening the POS always re-reads the live menu.
final posMenuProvider = FutureProvider.autoDispose<PosMenuData>((ref) {
  return ref.watch(posRepositoryProvider).fetchMenu();
});

/// Keeps the menu cache honest while the sale screen is visible.
///
/// Menu edits happen on the web admin; a change on any of the four menu tables
/// invalidates both the repository cache and the auto-disposed menu provider.
final posMenuRealtimeWatcherProvider = Provider.autoDispose<void>((ref) {
  final repo = ref.watch(posRepositoryProvider);
  Timer? timer;

  final channel = repo.subscribeToMenuChanges(
    onChange: () {
      timer?.cancel();
      timer = Timer(const Duration(milliseconds: 300), () {
        repo.invalidateMenuCache();
        ref.invalidate(posMenuProvider);
      });
    },
  );

  ref.onDispose(() {
    timer?.cancel();
    repo.unsubscribe(channel);
  });
});

/// Live floor: active tables plus open dine-in / pending take-away orders.
final posBoardProvider = FutureProvider.autoDispose<PosBoardData>((ref) {
  return ref.watch(posRepositoryProvider).fetchBoard();
});

/// Every table including inactive ones, with QR tokens (management screen).
final allTablesProvider = FutureProvider.autoDispose<List<TableWithToken>>((
  ref,
) {
  return ref.watch(posRepositoryProvider).fetchAllTables();
});

const _unset = Object();

/// Everything the cashier is building or has just submitted.
class PosSaleState {
  const PosSaleState({
    this.orderType = PosOrderType.dineIn,
    this.selectedTableId,
    this.pax = 2,
    this.customerName = '',
    this.orderNotes = '',
    this.cart = const [],
    this.paymentMethod = PosPaymentMethod.cash,
    this.includeCutlery = false,
    this.submitting = false,
    this.submitError,
    this.outcomeUncertain = false,
    this.reviewRequired = false,
    this.reviewMessage,
  });

  final PosOrderType orderType;
  final String? selectedTableId;
  final int pax;
  final String customerName;
  final String orderNotes;
  final List<PosCartLine> cart;
  final PosPaymentMethod paymentMethod;

  /// Opt-in cutlery for this order, sent to the server as `include_cutlery`.
  final bool includeCutlery;
  final bool submitting;

  /// Why the last submit failed, rendered inside the sale panel so the message
  /// is visible in both the docked and bottom-sheet layouts (a snackbar would
  /// sit underneath the sheet and look like nothing happened).
  final String? submitError;

  /// A previous create may have completed despite an interrupted response.
  final bool outcomeUncertain;

  /// The live menu changed while the sale was open. The cart has already been
  /// reconciled; the cashier must confirm the new total before charging.
  final bool reviewRequired;

  /// What changed, shown with the submit button.
  final String? reviewMessage;

  int get totalCents => posCartTotalCents(cart);
  int get itemCount => cart.fold<int>(0, (sum, line) => sum + line.quantity);

  /// Mirrors the web sale panel's submit gate.
  bool get canSubmit =>
      cart.isNotEmpty &&
      !submitting &&
      (orderType == PosOrderType.takeAway || selectedTableId != null) &&
      (orderType == PosOrderType.dineIn || customerName.trim().isNotEmpty);

  PosSaleState copyWith({
    PosOrderType? orderType,
    Object? selectedTableId = _unset,
    int? pax,
    String? customerName,
    String? orderNotes,
    List<PosCartLine>? cart,
    PosPaymentMethod? paymentMethod,
    bool? includeCutlery,
    bool? submitting,
    Object? submitError = _unset,
    bool? outcomeUncertain,
    bool? reviewRequired,
    Object? reviewMessage = _unset,
  }) {
    return PosSaleState(
      orderType: orderType ?? this.orderType,
      selectedTableId: identical(selectedTableId, _unset)
          ? this.selectedTableId
          : selectedTableId as String?,
      pax: pax ?? this.pax,
      customerName: customerName ?? this.customerName,
      orderNotes: orderNotes ?? this.orderNotes,
      cart: cart ?? this.cart,
      paymentMethod: paymentMethod ?? this.paymentMethod,
      includeCutlery: includeCutlery ?? this.includeCutlery,
      submitting: submitting ?? this.submitting,
      submitError: identical(submitError, _unset)
          ? this.submitError
          : submitError as String?,
      outcomeUncertain: outcomeUncertain ?? this.outcomeUncertain,
      reviewRequired: reviewRequired ?? this.reviewRequired,
      reviewMessage: identical(reviewMessage, _unset)
          ? this.reviewMessage
          : reviewMessage as String?,
    );
  }
}

class PosSaleNotifier extends Notifier<PosSaleState> {
  int _sessionGeneration = 0;
  int _saleRevision = 0;

  /// Identifies a draft across payment sheet dismissal and recovery.
  int get saleRevision => _saleRevision;

  void _updateDraft(PosSaleState updated) {
    _saleRevision++;
    state = updated;
  }

  /// Identifies the session that owns an asynchronous create request.
  int get sessionGeneration => _sessionGeneration;

  @override
  PosSaleState build() => const PosSaleState();

  void setOrderType(PosOrderType type) {
    if (state.orderType == type) return;
    _updateDraft(state.copyWith(orderType: type));
  }

  void selectTable(String? tableId) {
    if (state.selectedTableId == tableId) return;
    _updateDraft(state.copyWith(selectedTableId: tableId));
  }

  void setPax(int pax) {
    final clamped = pax.clamp(minPax, maxPax);
    if (state.pax == clamped) return;
    _updateDraft(state.copyWith(pax: clamped));
  }

  void setCustomerName(String name) {
    if (state.customerName == name) return;
    _updateDraft(state.copyWith(customerName: name));
  }

  void setOrderNotes(String notes) {
    if (state.orderNotes == notes) return;
    _updateDraft(state.copyWith(orderNotes: notes));
  }

  /// Adds a dish to the sale. Returns false when the sale already holds the
  /// API's maximum number of distinct lines.
  bool addItem(
    PosMenuItem item, {
    List<PosCartModifier> modifiers = const [],
    String notes = '',
    int quantity = 1,
  }) {
    if (!posCartCanAddLine(
      state.cart,
      item: item,
      modifiers: modifiers,
      notes: notes,
    )) {
      return false;
    }
    _updateDraft(
      state.copyWith(
        cart: addPosCartLine(
          state.cart,
          item: item,
          modifiers: modifiers,
          notes: notes,
          quantity: quantity,
        ),
      ),
    );
    return true;
  }

  void changeQuantity(String lineKey, int delta) {
    final line = state.cart.where((line) => line.key == lineKey).firstOrNull;
    if (line == null ||
        delta == 0 ||
        (delta > 0 && line.quantity == maxPosLineQuantity)) {
      return;
    }
    _updateDraft(
      state.copyWith(cart: changePosCartQuantity(state.cart, lineKey, delta)),
    );
  }

  void removeLine(String lineKey) {
    if (!state.cart.any((line) => line.key == lineKey)) return;
    _updateDraft(state.copyWith(cart: removePosCartLine(state.cart, lineKey)));
  }

  /// Clear the sale after a submit: cart, take-away name, order notes and payment choice.
  /// Order type, table and pax persist so a cashier can key another round for
  /// the same table.
  ///
  /// The duplicate-order guard survives a manual clear: [orderConfirmed] is
  /// only true after the server confirmed a create, so tapping Clear (or
  /// reopening the screen) cannot silently forget an order that may exist.
  void resetSale({bool orderConfirmed = false}) {
    _updateDraft(
      state.copyWith(
        cart: const [],
        customerName: '',
        orderNotes: '',
        paymentMethod: PosPaymentMethod.cash,
        includeCutlery: false,
        submitError: null,
        reviewRequired: false,
        reviewMessage: null,
        outcomeUncertain: orderConfirmed ? false : state.outcomeUncertain,
      ),
    );
  }

  void setOutcomeUncertain() {
    state = state.copyWith(outcomeUncertain: true);
  }

  /// Adopt a cart matched against the live menu. The cashier must confirm the
  /// updated total before the next Charge.
  void applyCartReconciliation(PosCartReconciliation result) {
    if (!result.reviewRequired) return;
    _updateDraft(
      state.copyWith(
        cart: result.cart,
        reviewRequired: result.reviewRequired,
        reviewMessage: result.reviewRequired ? result.message : null,
      ),
    );
  }

  void clearReviewRequired() {
    state = state.copyWith(reviewRequired: false, reviewMessage: null);
  }

  /// Wipe everything, including order type, table and pax.
  ///
  /// A new `PosScreen` is created on every sign-in, so a shared counter tablet
  /// must not inherit the previous cashier's table or party size — unlike
  /// [resetSale], which deliberately keeps that context for the next round.
  void clearForNewSession() {
    _sessionGeneration++;
    _updateDraft(const PosSaleState());
  }

  void setPaymentMethod(PosPaymentMethod method) {
    if (state.paymentMethod == method) return;
    _updateDraft(state.copyWith(paymentMethod: method));
  }

  void setIncludeCutlery(bool include) {
    if (state.includeCutlery == include) return;
    _updateDraft(state.copyWith(includeCutlery: include));
  }

  /// Start a new round at an occupied table from the board.
  void startTableOrder(RestaurantTable table, int? tablePax) {
    _updateDraft(
      state.copyWith(
        orderType: PosOrderType.dineIn,
        selectedTableId: table.id,
        pax: tablePax ?? 2,
        cart: const [],
        customerName: '',
        orderNotes: '',
        paymentMethod: PosPaymentMethod.cash,
        includeCutlery: false,
        submitError: null,
        reviewRequired: false,
        reviewMessage: null,
      ),
    );
  }

  void setSubmitting(bool submitting) {
    state = state.copyWith(submitting: submitting);
  }

  void setSubmitError(String? message) {
    state = state.copyWith(submitError: message);
  }
}

final posSaleProvider = NotifierProvider<PosSaleNotifier, PosSaleState>(
  PosSaleNotifier.new,
);

/// Keeps the table board and unpaid queue current.
///
/// A Realtime filter can only express one predicate and the board needs both
/// dine-in and counter take-away events, so any `orders` event triggers a
/// debounced refresh — mirroring the web POS hook. The screen watches this
/// only while its tab is visible, so hidden branches do not keep refetching.
final posRealtimeWatcherProvider = Provider.autoDispose<void>((ref) {
  final repo = ref.watch(posRepositoryProvider);
  Timer? timer;

  final channel = repo.subscribeToOrderChanges(
    onChange: () {
      timer?.cancel();
      timer = Timer(const Duration(milliseconds: 300), () {
        ref.invalidate(posBoardProvider);
      });
    },
  );

  ref.onDispose(() {
    timer?.cancel();
    repo.unsubscribe(channel);
  });
});
