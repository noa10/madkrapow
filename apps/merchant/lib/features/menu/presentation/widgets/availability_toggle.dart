import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../generated/database.dart';
import '../../providers/menu_providers.dart';

class AvailabilityToggle extends ConsumerStatefulWidget {
  const AvailabilityToggle({super.key, required this.item});

  final MenuItemsRow item;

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
    if (!_saving && oldWidget.item.isAvailable != widget.item.isAvailable) {
      _value = widget.item.isAvailable;
    }
  }

  Future<void> _toggle(bool value) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _value = value;
    });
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
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Failed to update availability: $e'),
          backgroundColor: AppColors.danger,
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
