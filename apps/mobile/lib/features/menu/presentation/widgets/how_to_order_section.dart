import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import 'info_section_header.dart';

/// "Two ways to order" section, with the GrabFood pill as a Grab-green
/// external-order button. Copy adapts to the server-side fulfilment switches,
/// mirroring `apps/web/src/components/home/HowToOrderSection.tsx`.
class HowToOrderSection extends StatelessWidget {
  const HowToOrderSection({
    super.key,
    this.onBrowseMenu,
    this.onGrabFoodTap,
    this.deliveryEnabled = true,
    this.pickupEnabled = true,
  });

  final VoidCallback? onBrowseMenu;
  final VoidCallback? onGrabFoodTap;
  final bool deliveryEnabled;
  final bool pickupEnabled;

  String get _heading {
    if (!deliveryEnabled && !pickupEnabled) return 'Order through GrabFood';
    if (!deliveryEnabled) return 'Order for pickup or Grab';
    return 'Two ways to order';
  }

  String get _subtitle {
    if (!deliveryEnabled && !pickupEnabled) {
      return "We're not taking app orders right now. Check back shortly, or "
          'order through GrabFood.';
    }
    if (!deliveryEnabled) {
      return 'Choose GrabFood for instant checkout, or order direct for '
          'self-pickup.';
    }
    return 'Choose GrabFood for instant checkout, or order direct '
        'for Lalamove delivery.';
  }

  String get _directHeading => deliveryEnabled ? 'Order direct' : 'Order for pickup';

  String get _directDescription {
    if (!deliveryEnabled && !pickupEnabled) {
      return "We're not taking app orders right now. Check back shortly, or "
          'order through GrabFood.';
    }
    if (!deliveryEnabled) {
      return 'Order here and collect at our store. No delivery fee, and '
          "we'll have it hot and ready.";
    }
    return 'Order here for Lalamove delivery, or choose '
        'self-pickup. The Lalamove fee is calculated at '
        'checkout, and the minimum order is RM 20.00.';
  }

  @override
  Widget build(BuildContext context) {
    final directIcon =
        deliveryEnabled ? Icons.delivery_dining : Icons.store_outlined;

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 40, 16, 40),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 1152),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              InfoSectionHeader(
                eyebrow: 'Choose your channel',
                title: _heading,
                subtitle: _subtitle,
              ),
              const SizedBox(height: 18),
              LayoutBuilder(
                builder: (context, constraints) {
                  final grabFoodCard = _OrderChannelCard(
                    icon: Icons.bolt,
                    iconColor: AppColors.emberText,
                    iconBackground: AppColors.emberSoft,
                    title: 'Order on GrabFood',
                    description:
                        'Prefer the Grab app? Find Mad Krapow on GrabFood for '
                        'instant checkout and Grab-managed delivery.',
                    action: _GrabFoodAction(onTap: onGrabFoodTap),
                  );
                  final directCard = _OrderChannelCard(
                    icon: directIcon,
                    iconColor: AppColors.herbText,
                    iconBackground: AppColors.herbSoft,
                    title: _directHeading,
                    description: _directDescription,
                    action: OutlinedButton.icon(
                      onPressed: onBrowseMenu,
                      icon: const Icon(Icons.restaurant_menu, size: 17),
                      label: const Text('Browse the menu'),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 44),
                        padding: const EdgeInsets.symmetric(horizontal: 18),
                        textStyle: Theme.of(
                          context,
                        ).textTheme.labelLarge?.copyWith(fontSize: 13),
                      ),
                    ),
                  );

                  if (constraints.maxWidth >= 600) {
                    return IntrinsicHeight(
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Expanded(child: grabFoodCard),
                          const SizedBox(width: 12),
                          Expanded(child: directCard),
                        ],
                      ),
                    );
                  }

                  return Column(
                    children: [
                      grabFoodCard,
                      const SizedBox(height: 12),
                      directCard,
                    ],
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _OrderChannelCard extends StatelessWidget {
  const _OrderChannelCard({
    required this.icon,
    required this.iconColor,
    required this.iconBackground,
    required this.title,
    required this.description,
    required this.action,
  });

  final IconData icon;
  final Color iconColor;
  final Color iconBackground;
  final String title;
  final String description;
  final Widget action;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AppCard(
      padding: const EdgeInsets.all(22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 44,
            height: 44,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: iconBackground,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Icon(icon, size: 20, color: iconColor),
          ),
          const SizedBox(height: 10),
          Text(
            title,
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            description,
            style: theme.textTheme.bodyMedium?.copyWith(
              fontSize: 13,
              height: 1.55,
              color: AppColors.muted,
            ),
          ),
          const SizedBox(height: 12),
          action,
        ],
      ),
    );
  }
}

/// The Grab order pill: GrabFood's brand green with the Grab wordmark.
class _GrabFoodAction extends StatelessWidget {
  const _GrabFoodAction({this.onTap});

  static const Color grabGreen = Color(0xFF00B14F);

  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final label = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          'grab',
          style: theme.textTheme.labelSmall?.copyWith(
            fontSize: 15,
            fontWeight: FontWeight.w900,
            letterSpacing: -0.2,
            color: Colors.white,
          ),
        ),
        const SizedBox(width: 6),
        Text(
          'Order on GrabFood',
          style: theme.textTheme.labelSmall?.copyWith(
            fontSize: 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 0,
            color: Colors.white,
          ),
        ),
      ],
    );

    if (onTap == null) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          color: grabGreen,
          borderRadius: AppRadii.pillRadius,
        ),
        child: label,
      );
    }

    return Material(
      color: grabGreen,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          child: label,
        ),
      ),
    );
  }
}
