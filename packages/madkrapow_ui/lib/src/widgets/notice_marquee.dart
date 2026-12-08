import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../utils/notice_settings.dart';

/// Parses a `#rgb`/`#rrggbb` color; returns null when it is not a color.
Color? noticeColorFromHex(String? hex) {
  if (hex == null) return null;
  var value = hex.trim().replaceFirst('#', '');
  if (value.length == 3) {
    value = value.split('').map((c) => '$c$c').join();
  }
  if (value.length != 6) return null;
  final parsed = int.tryParse(value, radix: 16);
  if (parsed == null) return null;
  return Color(0xFF000000 | parsed);
}

/// Scrolling storefront notice, mirroring the web `NoticeBar`.
///
/// The copy is repeated to fill the viewport and translated in two identical
/// halves so the loop is seamless. Honors the platform "reduce motion"
/// setting by rendering a single static copy, and pauses on tap.
class NoticeMarquee extends StatefulWidget {
  const NoticeMarquee({
    super.key,
    required this.text,
    required this.backgroundColor,
    required this.textColor,
    this.speedSeconds = NoticeSettings.defaultSpeedSeconds,
    this.height = NoticeSettings.barHeight,
    this.textStyle,
  });

  /// Copy scrolled across the bar.
  final String text;

  /// Bar background.
  final Color backgroundColor;

  /// Copy color.
  final Color textColor;

  /// Seconds per full loop.
  final int speedSeconds;

  /// Bar height in logical pixels.
  final double height;

  /// Overrides the default marquee typography.
  final TextStyle? textStyle;

  @override
  State<NoticeMarquee> createState() => _NoticeMarqueeState();
}

class _NoticeMarqueeState extends State<NoticeMarquee>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  bool _paused = false;

  static const double _labelPadding = 16;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: Duration(seconds: widget.speedSeconds),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // MediaQuery is the only place "reduce motion" is known, so the loop is
    // started here rather than in initState — and stopped entirely (no
    // ticking frames) when the platform asks for reduced motion.
    final reducedMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (reducedMotion || _paused) {
      _controller.stop();
    } else if (!_controller.isAnimating) {
      _controller.repeat();
    }
  }

  @override
  void didUpdateWidget(NoticeMarquee oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.speedSeconds != widget.speedSeconds) {
      _controller.duration = Duration(seconds: widget.speedSeconds);
      // Same guard as didChangeDependencies: reduced motion must not start a
      // ticker that renders nothing.
      final reducedMotion =
          MediaQuery.maybeDisableAnimationsOf(context) ?? false;
      if (!reducedMotion && !_paused) {
        _controller
          ..reset()
          ..repeat();
      }
    }
    if (oldWidget.text != widget.text) {
      _controller.value = 0;
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _togglePaused() {
    setState(() {
      _paused = !_paused;
      if (_paused) {
        _controller.stop();
      } else {
        _controller.repeat();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final reducedMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;

    return Semantics(
      label: widget.text,
      child: ExcludeSemantics(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: reducedMotion ? null : _togglePaused,
          child: Container(
            key: const Key('notice-marquee-bar'),
            height: widget.height,
            color: widget.backgroundColor,
            child: LayoutBuilder(
              builder: (context, constraints) {
                final style =
                    (widget.textStyle ??
                            const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              letterSpacing: 0.2,
                            ))
                        .copyWith(color: widget.textColor);

                if (reducedMotion) {
                  return Center(
                    child: Text(
                      widget.text,
                      style: style,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  );
                }

                final textWidth = _measure(context, widget.text, style);
                if (textWidth <= 0 || !constraints.hasBoundedWidth) {
                  return Center(
                    child: Text(
                      widget.text,
                      style: style,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  );
                }

                final labelWidth = textWidth + _labelPadding * 2;
                final copies = math.max(
                  1,
                  (constraints.maxWidth / labelWidth).ceil(),
                );
                final halfWidth = copies * labelWidth;

                Widget label() => Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: _labelPadding,
                  ),
                  child: Text(
                    widget.text,
                    style: style,
                    maxLines: 1,
                    softWrap: false,
                  ),
                );

                Widget half() => Row(
                  mainAxisSize: MainAxisSize.min,
                  children: List.generate(copies, (_) => label()),
                );

                return ClipRect(
                  child: OverflowBox(
                    alignment: Alignment.centerLeft,
                    maxWidth: double.infinity,
                    child: AnimatedBuilder(
                      animation: _controller,
                      builder: (context, child) => Transform.translate(
                        offset: Offset(-halfWidth * _controller.value, 0),
                        child: child,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [half(), half()],
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }

  /// Lays the copy out unconstrained to learn its natural width.
  ///
  /// Uses the ambient [MediaQuery.textScalerOf] so the measurement matches the
  /// [Text] widgets actually rendered; otherwise the loop geometry is wrong
  /// whenever the user has a non-default font scale.
  double _measure(BuildContext context, String text, TextStyle style) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      maxLines: 1,
    )..layout();
    return painter.width;
  }
}
