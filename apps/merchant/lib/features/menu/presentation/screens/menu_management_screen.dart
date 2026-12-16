import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../config/routes.dart';
import '../../../../core/widgets/async_value_widget.dart';
import '../../providers/menu_providers.dart';
import '../../data/menu_repository.dart';
import '../widgets/category_section.dart';

class MenuManagementScreen extends ConsumerStatefulWidget {
  const MenuManagementScreen({super.key});

  @override
  ConsumerState<MenuManagementScreen> createState() =>
      _MenuManagementScreenState();
}

class _MenuManagementScreenState extends ConsumerState<MenuManagementScreen> {
  VoidCallback? _unsubscribeMenu;
  bool _isReordering = false;

  @override
  void initState() {
    super.initState();
    // Subscribe to realtime menu change notifications
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final repo = ref.read(menuRepositoryProvider);
      final channel = repo.subscribeToMenuChanges(
        onChange: () {
          if (!mounted) return;
          ref.invalidate(categoriesWithItemsProvider);
        },
      );
      _unsubscribeMenu = () => repo.unsubscribeFromChannel(channel);
    });
  }

  @override
  void dispose() {
    // Use the repository that created the channel, not a WidgetRef after
    // unmount. This also keeps theme rebuilds from replacing subscriptions.
    _unsubscribeMenu?.call();
    super.dispose();
  }

  Future<void> _moveCategory(int fromIndex, int toIndex) async {
    if (_isReordering) return;

    final categories = ref.read(categoriesWithItemsProvider).valueOrNull;
    if (categories == null || categories.isEmpty) return;

    setState(() => _isReordering = true);

    final reordered = List<CategoryWithItems>.from(categories);
    final item = reordered.removeAt(fromIndex);
    reordered.insert(toIndex, item);

    try {
      final repo = ref.read(menuRepositoryProvider);
      await repo.reorderCategories(
        reordered.map((c) => c.category.id).toList(),
      );
      ref.invalidate(categoriesWithItemsProvider);
    } finally {
      if (mounted) {
        setState(() => _isReordering = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final categoriesAsync = ref.watch(categoriesWithItemsProvider);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Menu Management'),
        actions: [
          IconButton(
            icon: const Icon(Icons.tune),
            tooltip: 'Manage Modifiers',
            onPressed: () => context.push(AppRoutes.modifiers),
          ),
          IconButton(
            icon: const Icon(Icons.add),
            tooltip: 'Add Category',
            onPressed: () => context.push(AppRoutes.categoryNew),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(categoriesWithItemsProvider);
        },
        child: AsyncValueWidget(
          value: categoriesAsync,
          data: (categories) {
            if (categories.isEmpty) {
              return AppEmptyState(
                icon: Icons.restaurant_menu,
                title: 'No menu categories yet',
                message: 'Create a category to start building your menu.',
                action: FilledButton.icon(
                  onPressed: () => context.push(AppRoutes.categoryNew),
                  icon: const Icon(Icons.add),
                  label: const Text('Add Category'),
                ),
              );
            }
            return ListView.builder(
              padding: const EdgeInsets.all(8),
              itemCount: categories.length,
              itemBuilder: (context, index) {
                final categoryWithItems = categories[index];
                return AbsorbPointer(
                  absorbing: _isReordering,
                  child: CategorySection(
                    category: categoryWithItems.category,
                    items: categoryWithItems.items,
                    canMoveUp: index > 0,
                    canMoveDown: index < categories.length - 1,
                    onMoveUp: () => _moveCategory(index, index - 1),
                    onMoveDown: () => _moveCategory(index, index + 1),
                  ),
                );
              },
            );
          },
        ),
      ),
    );
  }
}
