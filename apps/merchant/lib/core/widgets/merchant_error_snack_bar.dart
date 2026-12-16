import 'package:flutter/material.dart';

/// Error feedback has a distinct foreground from ordinary light snackbars.
/// Keep the existing dark colors while using the semantic error pair in Light.
SnackBar merchantErrorSnackBar(
  BuildContext context, {
  required Widget content,
  SnackBarAction? action,
}) {
  final theme = Theme.of(context);
  return SnackBar(
    backgroundColor: theme.colorScheme.error,
    content: theme.brightness == Brightness.light
        ? DefaultTextStyle.merge(
            style: TextStyle(color: theme.colorScheme.onError),
            child: content,
          )
        : content,
    action: action,
  );
}
