import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/menu/data/menu_repository.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/item_order_widgets.dart';
import 'package:madkrapow_mobile/generated/tables/modifier_groups.dart';
import 'package:madkrapow_mobile/generated/tables/modifiers.dart';

void main() {
  testWidgets('optional multi-select group shows tag, deltas, and toggles', (
    tester,
  ) async {
    final group = _group(id: 'group-extras', name: 'Extras', maxSelections: 3);
    final egg = _modifier(
      groupId: group.id,
      id: 'modifier-egg',
      name: 'Extra Egg',
      priceDeltaCents: 200,
    );
    final lessRice = _modifier(
      groupId: group.id,
      id: 'modifier-less-rice',
      name: 'Less Rice',
      priceDeltaCents: -100,
    );
    ModifiersRow? toggled;
    final semantics = tester.ensureSemantics();

    await _pumpSection(
      tester,
      group: ModifierGroupWithModifiers(
        group: group,
        modifiers: [egg, lessRice],
        isRequired: false,
      ),
      onToggle: (modifier) => toggled = modifier,
    );

    expect(find.text('Optional · Up to 3 choices'), findsOneWidget);
    expect(find.text('+RM 2.00'), findsOneWidget);
    expect(find.text('-RM 1.00'), findsOneWidget);
    expect(
      tester.getSemantics(find.text('Extra Egg')),
      isSemantics(
        label: 'Extra Egg\n+RM 2.00',
        hasCheckedState: true,
        isChecked: false,
        isInMutuallyExclusiveGroup: false,
      ),
    );

    final tile = tester.getSize(
      find
          .ancestor(of: find.text('Extra Egg'), matching: find.byType(Material))
          .first,
    );
    expect(tile.height, greaterThanOrEqualTo(48));
    expect(tile.height, lessThanOrEqualTo(50));

    await tester.tap(find.text('Extra Egg'));
    await tester.pumpAndSettle();

    expect(toggled?.id, egg.id);
    semantics.dispose();
  });

  testWidgets('range tag includes every minimum above zero', (tester) async {
    final oneOfThree = _group(
      id: 'group-one-of-three',
      name: 'Spice Level',
      minSelections: 1,
      maxSelections: 3,
    );
    final twoOfThree = _group(
      id: 'group-two-of-three',
      name: 'Sides',
      minSelections: 2,
      maxSelections: 3,
    );
    final exactTwo = _group(
      id: 'group-exact-two',
      name: 'Sauces',
      minSelections: 2,
      maxSelections: 2,
    );

    await _pumpSection(
      tester,
      group: ModifierGroupWithModifiers(
        group: oneOfThree,
        modifiers: [
          _modifier(groupId: oneOfThree.id, id: 'one-a', name: 'Mild'),
          _modifier(groupId: oneOfThree.id, id: 'one-b', name: 'Hot'),
          _modifier(groupId: oneOfThree.id, id: 'one-c', name: 'Thai Hot'),
        ],
        isRequired: true,
      ),
      onToggle: (_) {},
      extraChildren: [
        ItemModifierGroupSection(
          group: ModifierGroupWithModifiers(
            group: twoOfThree,
            modifiers: [
              _modifier(groupId: twoOfThree.id, id: 'two-a', name: 'Rice'),
              _modifier(groupId: twoOfThree.id, id: 'two-b', name: 'Fries'),
              _modifier(groupId: twoOfThree.id, id: 'two-c', name: 'Salad'),
            ],
            isRequired: true,
          ),
          selectedModifiers: const [],
          onToggle: (_) {},
        ),
        ItemModifierGroupSection(
          group: ModifierGroupWithModifiers(
            group: exactTwo,
            modifiers: [
              _modifier(groupId: exactTwo.id, id: 'exact-a', name: 'Mayo'),
              _modifier(groupId: exactTwo.id, id: 'exact-b', name: 'Chili'),
            ],
            isRequired: true,
          ),
          selectedModifiers: const [],
          onToggle: (_) {},
        ),
      ],
    );

    expect(find.text('Required · 1-3 choices'), findsOneWidget);
    expect(find.text('Required · 2-3 choices'), findsOneWidget);
    expect(find.text('Required · 2 choices'), findsOneWidget);
  });

  testWidgets('disabled group rows stay visible but ignore taps', (
    tester,
  ) async {
    final group = _group(
      id: 'group-disabled',
      name: 'Spice Level',
      minSelections: 1,
      maxSelections: 1,
    );
    var taps = 0;
    final semantics = tester.ensureSemantics();

    await _pumpSection(
      tester,
      group: ModifierGroupWithModifiers(
        group: group,
        modifiers: [
          _modifier(groupId: group.id, id: 'modifier-hot', name: 'Hot'),
        ],
        isRequired: true,
      ),
      onToggle: (_) => taps++,
      enabled: false,
    );

    expect(
      tester.getSemantics(find.text('Hot')),
      isSemantics(
        label: 'Hot',
        hasCheckedState: true,
        isChecked: false,
        hasEnabledState: true,
        isEnabled: false,
      ),
    );

    await tester.tap(find.text('Hot'));
    await tester.pumpAndSettle();

    expect(taps, 0);
    semantics.dispose();
  });
}

Future<void> _pumpSection(
  WidgetTester tester, {
  required ModifierGroupWithModifiers group,
  required ValueChanged<ModifiersRow> onToggle,
  bool enabled = true,
  List<Widget> extraChildren = const [],
}) {
  return tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: Column(
            children: [
              ItemModifierGroupSection(
                group: group,
                selectedModifiers: const [],
                onToggle: onToggle,
                enabled: enabled,
              ),
              ...extraChildren,
            ],
          ),
        ),
      ),
    ),
  );
}

ModifierGroupsRow _group({
  required String id,
  required String name,
  int minSelections = 0,
  int maxSelections = 1,
}) {
  return ModifierGroupsRow.fromJson({
    'id': id,
    'name': name,
    'description': null,
    'min_selections': minSelections,
    'max_selections': maxSelections,
    'sort_order': 0,
  });
}

ModifiersRow _modifier({
  required String groupId,
  required String id,
  required String name,
  int priceDeltaCents = 0,
}) {
  return ModifiersRow.fromJson({
    'id': id,
    'modifier_group_id': groupId,
    'name': name,
    'price_delta_cents': priceDeltaCents,
    'is_available': true,
    'sort_order': 0,
  });
}
