import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../data/pos_offline_access.dart';
import '../../data/pos_offline_lease.dart';
import 'pos_ui.dart';

/// Shown in place of the sale UI when the offline POS lease is missing,
/// expired, or still being checked. Never hides the Pending sales entry so
/// syncing and print review keep working while locked.
class PosOfflineLockPanel extends StatefulWidget {
  const PosOfflineLockPanel({super.key, required this.controller});

  final PosOfflineLeaseController controller;

  @override
  State<PosOfflineLockPanel> createState() => _PosOfflineLockPanelState();
}

class _PosOfflineLockPanelState extends State<PosOfflineLockPanel> {
  final _pinController = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _pinController.dispose();
    super.dispose();
  }

  Future<void> _unlock() async {
    if (_busy) return;
    final pin = _pinController.text.trim();
    if (!isValidPosPin(pin)) {
      setState(() => _error = 'Enter your 4 to 6 digit PIN.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    // Let the busy state paint before the PBKDF2 derivation starts.
    await Future<void>.delayed(const Duration(milliseconds: 50));
    try {
      if (!mounted) return;
      final result = await widget.controller.unlockWithPin(pin);
      if (!mounted) return;
      setState(() {
        switch (result) {
          case PosOfflinePinUnlockResult.unlocked:
            _pinController.clear();
            _error = null;
          case PosOfflinePinUnlockResult.wrongPin:
            final left = widget.controller.pinAttemptsRemaining;
            _error =
                'Incorrect PIN. $left ${left == 1 ? 'attempt' : 'attempts'} remaining.';
          case PosOfflinePinUnlockResult.lockedOut:
            _error = 'Too many attempts. Wait a minute before trying again.';
          case PosOfflinePinUnlockResult.notConfigured:
            _error = 'No offline PIN is set for this device.';
          case PosOfflinePinUnlockResult.signInRequired:
            _error = 'Sign in online again to continue.';
        }
      });
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not unlock the POS. Try again.');
      }
    } finally {
      if (mounted && _busy) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _verifyOnline() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.controller.verifyIfNeeded(force: true);
      if (!mounted) return;
      setState(() {
        _error = switch (result) {
          null => 'Still offline. Connect to the internet and try again.',
          PosOfflineVerifyResult.verified => null,
          PosOfflineVerifyResult.rejected =>
            'This session is no longer valid. Sign in again as this cashier.',
          PosOfflineVerifyResult.unreachable =>
            'Could not reach the server. Check the connection and try again.',
        };
      });
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'Could not verify online. Check the connection and try again.',
        );
      }
    } finally {
      if (mounted && _busy) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final controller = widget.controller;
        final colors = AppColors.of(context);
        if (controller.checking) {
          return const Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                PosBusy(size: 28),
                SizedBox(height: 12),
                Text('Checking offline POS access…'),
              ],
            ),
          );
        }
        final signInRequired = controller.signInRequired;
        final hasPin = controller.pinConfigured && !signInRequired;
        final title = signInRequired
            ? 'Sign in again'
            : hasPin
            ? 'POS is locked'
            : 'Offline POS locked';
        final message = signInRequired
            ? 'The server no longer accepts this session. Reconnect to the '
                  'internet and sign in again as this cashier.'
            : hasPin
            ? 'Enter your offline PIN to keep taking orders. An internet '
                  'connection also verifies this cashier automatically.'
            : 'Offline access for this cashier needs to be verified online. '
                  'Reconnect to the internet, or set an offline PIN from the '
                  'POS toolbar while access is active so you can unlock '
                  'offline next time.';
        return Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(Icons.lock_outline, size: 40, color: colors.muted),
                  const SizedBox(height: 12),
                  Text(
                    title,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    message,
                    textAlign: TextAlign.center,
                    style: Theme.of(
                      context,
                    ).textTheme.bodyMedium?.copyWith(color: colors.muted),
                  ),
                  const SizedBox(height: 16),
                  if (_error case final String error) ...[
                    PosErrorBanner(error),
                    const SizedBox(height: 12),
                  ],
                  if (hasPin) ...[
                    TextField(
                      key: const ValueKey('pos-offline-pin-field'),
                      controller: _pinController,
                      enabled: !_busy,
                      obscureText: true,
                      keyboardType: TextInputType.number,
                      textInputAction: TextInputAction.done,
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      maxLength: PosOfflineLeaseController.maxPinLength,
                      onSubmitted: (_) => _unlock(),
                      decoration: const InputDecoration(
                        labelText: 'Offline PIN',
                        border: OutlineInputBorder(),
                        counterText: '',
                      ),
                    ),
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      key: const ValueKey('pos-offline-unlock-button'),
                      onPressed: _busy ? null : _unlock,
                      icon: _busy
                          ? const PosBusy(size: 16)
                          : const Icon(Icons.lock_open_outlined),
                      label: const Text('Unlock POS'),
                    ),
                    const SizedBox(height: 4),
                    TextButton(
                      onPressed: _busy ? null : _verifyOnline,
                      child: const Text('Verify online instead'),
                    ),
                  ] else ...[
                    FilledButton.icon(
                      key: const ValueKey('pos-offline-verify-button'),
                      onPressed: _busy ? null : _verifyOnline,
                      icon: _busy
                          ? const PosBusy(size: 16)
                          : const Icon(Icons.refresh),
                      label: const Text('Verify online'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
