import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

/// Bottom sheet that lets the cashier drag or tap between half and full height.
Future<void> showPosSaleSheet(
  BuildContext context, {
  required WidgetBuilder builder,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    // The sheet has its own handle and close button, so the route must not
    // also drag-dismiss it.
    enableDrag: false,
    backgroundColor: Colors.transparent,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl)),
    ),
    builder: (sheetContext) => PosSaleSheet(
      onClose: () => Navigator.of(sheetContext).pop(),
      child: builder(sheetContext),
    ),
  );
}

class PosSaleSheet extends StatefulWidget {
  const PosSaleSheet({super.key, required this.child, required this.onClose});

  final Widget child;
  final VoidCallback onClose;

  @override
  State<PosSaleSheet> createState() => _PosSaleSheetState();
}

class _PosSaleSheetState extends State<PosSaleSheet> {
  static const _collapsedFraction = 0.5;
  static const _defaultFraction = 0.85;
  static const _expandedFraction = 1.0;
  static const _handleHeight = 48.0;
  static const _handleBarHeight = 4.0;
  static const _dismissDistance = 96.0;
  static const _expandDistance = 48.0;
  static const _flingSpeed = 350.0;

  late VelocityTracker _velocity;
  double _fraction = _defaultFraction;
  bool _fromHeader = false;
  int? _pointer;
  Offset _origin = Offset.zero;
  double _pull = 0;

  void _startPull(PointerDownEvent event) {
    if (_pointer != null) {
      _endPull(false);
      return;
    }
    _pointer = event.pointer;
    _velocity = VelocityTracker.withKind(event.kind)
      ..addPosition(event.timeStamp, event.position);
    _origin = event.position;
    _fromHeader = event.localPosition.dy <= _handleHeight;
  }

  void _updatePull(PointerMoveEvent event) {
    if (_pointer != event.pointer) return;
    _velocity.addPosition(event.timeStamp, event.position);
    final delta = event.position - _origin;
    if (_pull == 0 && delta.distance < kTouchSlop) return;
    if (delta.dy.abs() <= delta.dx.abs() || (delta.dy < 0 && !_fromHeader)) {
      _endPull(false);
      return;
    }
    setState(() => _pull = delta.dy);
  }

  void _endPull(bool released) {
    _pointer = null;
    if (_pull == 0) return;
    final distance = _pull;
    final speed = released ? _velocity.getVelocity().pixelsPerSecond.dy : 0.0;
    if (released &&
        (distance >= _dismissDistance ||
            (distance > 0 && speed >= _flingSpeed))) {
      widget.onClose();
      if (!mounted || ModalRoute.isCurrentOf(context) == false) return;
    }
    setState(() {
      _pull = 0;
      if (released &&
          distance < 0 &&
          (distance <= -_expandDistance || speed <= -_flingSpeed)) {
        _fraction = _expandedFraction;
      }
    });
  }

  bool _onScrollStart(ScrollStartNotification notification) {
    final metrics = notification.metrics;
    if (notification.dragDetails != null &&
        metrics.axis == Axis.vertical &&
        metrics.extentBefore > 0) {
      _endPull(false);
    }
    return false;
  }

  void _toggle() {
    setState(() {
      _fraction = _fraction >= 0.95 ? _collapsedFraction : _expandedFraction;
    });
  }

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    final keyboard = media.viewInsets.bottom;
    final available = (media.size.height - keyboard)
        .clamp(0.0, double.infinity)
        .toDouble();
    final handleHeight = _handleHeight < available ? _handleHeight : available;
    final requestedHeight = available * _fraction - (_pull < 0 ? _pull : 0);
    final sheetHeight = available <= handleHeight
        ? available
        : requestedHeight.clamp(handleHeight, available).toDouble();

    // Lift the sheet above the keyboard and shrink it to the space that is
    // left, so the Charge footer stays reachable while the cashier types.
    return AnimatedPadding(
      duration: const Duration(milliseconds: 180),
      curve: Curves.easeOut,
      padding: EdgeInsets.only(bottom: keyboard),
      child: Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: _startPull,
        onPointerMove: _updatePull,
        onPointerUp: (event) {
          if (_pointer == event.pointer) _endPull(true);
        },
        onPointerCancel: (event) {
          if (_pointer == event.pointer) _endPull(false);
        },
        child: AnimatedSlide(
          duration: _pull > 0
              ? Duration.zero
              : const Duration(milliseconds: 180),
          offset: Offset(
            0,
            sheetHeight > 0 && _pull > 0 ? _pull / sheetHeight : 0,
          ),
          child: AnimatedContainer(
            duration: _pull < 0
                ? Duration.zero
                : const Duration(milliseconds: 220),
            curve: Curves.easeOutCubic,
            height: sheetHeight,
            child: Material(
              color: AppColors.of(context).surface,
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(AppRadii.xl),
              ),
              child: Column(
                children: [
                  SizedBox(
                    height: handleHeight,
                    child: Row(
                      children: [
                        SizedBox(width: handleHeight),
                        Expanded(
                          child: Semantics(
                            button: true,
                            label: _fraction >= 0.95
                                ? 'Collapse current sale'
                                : 'Expand current sale',
                            child: GestureDetector(
                              key: const Key('pos-sale-sheet-handle'),
                              behavior: HitTestBehavior.opaque,
                              onTap: _toggle,
                              child: Center(
                                child: Container(
                                  width: 40,
                                  height: _handleBarHeight,
                                  decoration: BoxDecoration(
                                    color: AppColors.of(
                                      context,
                                    ).muted.withValues(alpha: 0.55),
                                    borderRadius: BorderRadius.circular(2),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                        IconButton(
                          key: const Key('pos-sale-sheet-close'),
                          onPressed: widget.onClose,
                          tooltip: 'Close sale',
                          constraints: BoxConstraints.tightFor(
                            width: handleHeight,
                            height: handleHeight,
                          ),
                          padding: EdgeInsets.zero,
                          iconSize: 20,
                          icon: const Icon(Icons.close),
                        ),
                      ],
                    ),
                  ),
                  Expanded(
                    child: NotificationListener<ScrollStartNotification>(
                      onNotification: _onScrollStart,
                      child: widget.child,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
