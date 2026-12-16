import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../generated/database.dart';
import '../../providers/menu_providers.dart';
import '../../../../core/widgets/merchant_error_snack_bar.dart';

class AvailabilityToggle extends ConsumerStatefulWidget {
  const AvailabilityToggle({
    super.key,
    required this.item,
    this.onAvailabilityChanged,
  });

  final MenuItemsRow item;

  /// Notified with the value the UI is currently showing — the optimistic
  /// flip at the start of a save, and the reverted value when a save fails.
  /// Hosts use it to keep row chrome (strikethrough, dimming) in sync with
  /// the switch until the refetch lands. Not called for external data
  /// changes; hosts pick those up from the item itself on rebuild.
  final ValueChanged<bool>? onAvailabilityChanged;

  @override
  ConsumerState<AvailabilityToggle> createState() => _AvailabilityToggleState();
}

class _AvailabilityToggleState extends ConsumerState<AvailabilityToggle> {
  late bool _value;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _value = widget.item.isAvailable;
  }

  @override
  void didUpdateWidget(covariant AvailabilityToggle oldWidget) {
    super.didUpdateWidget(oldWidget);
    // Compare against the displayed value, not the previous snapshot: with
    // coalesced realtime, consecutive snapshots can be equal while the data
    // has already moved away from what the switch shows. Any idle snapshot
    // that disagrees with the display wins.
    if (!_saving && widget.item.isAvailable != _value) {
      _value = widget.item.isAvailable;
    }
  }

  Future<void> _toggle(bool value) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _value = value;
    });
    widget.onAvailabilityChanged?.call(value);
    try {
      await ref
          .read(menuRepositoryProvider)
          .toggleItemAvailability(widget.item.id, value);
      if (!mounted) return;
      setState(() => _saving = false);
      ref.invalidate(categoriesWithItemsProvider);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _value = widget.item.isAvailable;
      });
      widget.onAvailabilityChanged?.call(widget.item.isAvailable);
      ScaffoldMessenger.of(context).showSnackBar(
        merchantErrorSnackBar(
          context,
          content: Text('Failed to update availability: $e'),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Availability for ${widget.item.name}',
      toggled: _value,
      child: Switch(value: _value, onChanged: _saving ? null : _toggle),
    );
  }
}
