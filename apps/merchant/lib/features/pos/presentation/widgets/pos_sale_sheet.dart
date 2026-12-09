import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

/// Bottom sheet that lets the cashier drag or tap between half and full height.
class PosSaleSheet extends StatefulWidget {
  const PosSaleSheet({super.key, required this.child});

  final Widget child;

  @override
  State<PosSaleSheet> createState() => _PosSaleSheetState();
}

class _PosSaleSheetState extends State<PosSaleSheet> {
  static const _collapsedFraction = 0.5;
  static const _defaultFraction = 0.85;
  static const _expandedFraction = 1.0;

  double _fraction = _defaultFraction;
  bool _dragging = false;

  double _availableHeight(BuildContext context) {
    final media = MediaQuery.of(context);
    return media.size.height - media.viewInsets.bottom;
  }

  void _onDragUpdate(DragUpdateDetails details) {
    final available = _availableHeight(context);
    if (available <= 0) return;
    setState(() {
      _fraction = (_fraction - details.delta.dy / available).clamp(
        _collapsedFraction,
        _expandedFraction,
      );
    });
  }

  void _onDragEnd(DragEndDetails details) {
    final velocity = details.primaryVelocity ?? 0;
    final double target;
    if (velocity <= -350) {
      target = _expandedFraction;
    } else if (velocity >= 350) {
      target = _collapsedFraction;
    } else {
      target = [_collapsedFraction, _defaultFraction, _expandedFraction].reduce(
        (a, b) => (a - _fraction).abs() <= (b - _fraction).abs() ? a : b,
      );
    }
    setState(() {
      _dragging = false;
      _fraction = target;
    });
  }

  void _toggle() {
    setState(() {
      _dragging = false;
      _fraction = _fraction >= 0.95 ? _collapsedFraction : _expandedFraction;
    });
  }

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    final keyboard = media.viewInsets.bottom;
    final available = media.size.height - keyboard;

    // Lift the sheet above the keyboard and shrink it to the space that is
    // left, so the Charge footer stays reachable while the cashier types.
    return AnimatedPadding(
      duration: const Duration(milliseconds: 180),
      curve: Curves.easeOut,
      padding: EdgeInsets.only(bottom: keyboard),
      child: AnimatedContainer(
        duration: _dragging ? Duration.zero : const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
        height: available * _fraction,
        child: Column(
          children: [
            Semantics(
              button: true,
              label: _fraction >= 0.95
                  ? 'Collapse current sale'
                  : 'Expand current sale',
              child: GestureDetector(
                key: const Key('pos-sale-sheet-handle'),
                behavior: HitTestBehavior.opaque,
                onTap: _toggle,
                onVerticalDragStart: (_) => setState(() => _dragging = true),
                onVerticalDragUpdate: _onDragUpdate,
                onVerticalDragEnd: _onDragEnd,
                child: SizedBox(
                  height: 28,
                  child: Center(
                    child: Container(
                      width: 40,
                      height: 4,
                      decoration: BoxDecoration(
                        color: AppColors.muted.withValues(alpha: 0.55),
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            Expanded(child: widget.child),
          ],
        ),
      ),
    );
  }
}
