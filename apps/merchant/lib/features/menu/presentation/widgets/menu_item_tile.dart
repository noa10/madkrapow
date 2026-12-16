import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../../generated/database.dart';
import '../../data/menu_visibility.dart';
import 'availability_toggle.dart';

class MenuItemTile extends StatefulWidget {
  const MenuItemTile({super.key, required this.item});

  final MenuItemsRow item;

  @override
  State<MenuItemTile> createState() => _MenuItemTileState();
}

class _MenuItemTileState extends State<MenuItemTile> {
  static const _imageRadius = BorderRadius.all(Radius.circular(8));
  static const _imageSize = 40.0;

  /// Availability shown by the switch while a save is in flight (optimistic
  /// or reverted). Null once the refetched [MenuItemTile.item] catches up, so
  /// external changes flow through from the data again.
  bool? _reportedAvailability;

  @override
  void didUpdateWidget(covariant MenuItemTile oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_reportedAvailability != null &&
        widget.item.isAvailable == _reportedAvailability) {
      _reportedAvailability = null;
    }
  }

  void _onAvailabilityChanged(bool value) {
    setState(() {
      _reportedAvailability = value == widget.item.isAvailable ? null : value;
    });
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final isAvailable = _reportedAvailability ?? item.isAvailable;
    final hasImage = item.imageUrl != null && item.imageUrl!.isNotEmpty;
    final grabPrice = _grabPriceCents(item);
    final grabPickupPrice = grabItemPickupPriceCents(item.toJson());

    Widget leadingWidget;
    if (hasImage) {
      leadingWidget = ClipRRect(
        borderRadius: _imageRadius,
        child: CachedNetworkImage(
          imageUrl: item.imageUrl!,
          width: _imageSize,
          height: _imageSize,
          fit: BoxFit.cover,
          placeholder: (context, url) => const SizedBox(
            width: _imageSize,
            height: _imageSize,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
          errorWidget: (context, url, error) => _fallbackTile(isAvailable),
        ),
      );
    } else {
      leadingWidget = _fallbackTile(isAvailable);
    }

    if (!isAvailable) {
      leadingWidget = Opacity(opacity: 0.5, child: leadingWidget);
    }

    return ListTile(
      onTap: () => context.push('/menu/items/${item.id}'),
      leading: leadingWidget,
      title: Text(
        item.name,
        style: TextStyle(
          fontWeight: FontWeight.w600,
          decoration: isAvailable ? null : TextDecoration.lineThrough,
        ),
      ),
      subtitle: Text.rich(
        TextSpan(
          children: [
            TextSpan(text: formatPrice(item.priceCents)),
            if (grabPrice != null) ...[
              const TextSpan(text: ' · '),
              TextSpan(
                text: 'Grab ${formatPrice(grabPrice)}',
                style: TextStyle(color: AppColors.of(context).sesame),
              ),
            ],
            if (grabPickupPrice != null) ...[
              const TextSpan(text: ' · '),
              TextSpan(
                text: 'Pickup ${formatPrice(grabPickupPrice)}',
                style: TextStyle(color: AppColors.of(context).sesame),
              ),
            ],
          ],
        ),
        style: TextStyle(
          fontWeight: FontWeight.w500,
          color: AppColors.of(context).emberText,
        ),
      ),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          AvailabilityToggle(
            item: item,
            onAvailabilityChanged: _onAvailabilityChanged,
          ),
          const Icon(Icons.chevron_right),
        ],
      ),
    );
  }

  int? _grabPriceCents(MenuItemsRow item) => grabItemPriceCents(item.toJson());

  Widget _fallbackTile(bool isAvailable) {
    return Container(
      width: _imageSize,
      height: _imageSize,
      decoration: BoxDecoration(
        color: isAvailable
            ? AppColors.of(context).herb
            : AppColors.of(context).surface3,
        borderRadius: _imageRadius,
      ),
      child: Icon(
        isAvailable ? Icons.restaurant : Icons.block,
        color: isAvailable
            ? AppColors.of(context).onAccent
            : AppColors.of(context).muted,
        size: 20,
      ),
    );
  }
}
