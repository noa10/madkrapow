import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../data/pos_offline_access.dart';
import '../../data/pos_offline_lease.dart';
import 'pos_ui.dart';

/// Sets or changes the local offline POS PIN. Pops `true` when a PIN was saved.
class PosOfflinePinDialog extends StatefulWidget {
  const PosOfflinePinDialog({super.key, required this.controller});

  final PosOfflineLeaseController controller;

  @override
  State<PosOfflinePinDialog> createState() => _PosOfflinePinDialogState();
}

class _PosOfflinePinDialogState extends State<PosOfflinePinDialog> {
  final _currentPin = TextEditingController();
  final _newPin = TextEditingController();
  final _confirmPin = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _currentPin.dispose();
    _newPin.dispose();
    _confirmPin.dispose();
    super.dispose();
  }

  String? _validateNewPin() {
    final newPin = _newPin.text.trim();
    if (!isValidPosPin(newPin)) return 'Use 4 to 6 digits.';
    if (newPin != _confirmPin.text.trim()) {
      return 'The new PINs do not match.';
    }
    return null;
  }

  Future<void> _submit() async {
    if (_busy) return;
    final controller = widget.controller;
    final changing = controller.pinConfigured;
    final current = _currentPin.text.trim();
    if (changing && !isValidPosPin(current)) {
      setState(() => _error = 'Enter your current 4 to 6 digit PIN.');
      return;
    }
    final validation = _validateNewPin();
    if (validation != null) {
      setState(() => _error = validation);
      return;
    }
    final newPin = _newPin.text.trim();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await Future<void>.delayed(const Duration(milliseconds: 50));
      if (!mounted) return;
      if (!changing) {
        final result = await controller.setPin(newPin);
        if (!mounted) return;
        if (result == PosOfflinePinSetupResult.saved) {
          setState(() => _busy = false);
          Navigator.of(context).pop(true);
          return;
        }
        setState(() {
          _error = switch (result) {
            PosOfflinePinSetupResult.saved => null,
            PosOfflinePinSetupResult.invalidPin => 'Use 4 to 6 digits.',
            PosOfflinePinSetupResult.alreadyConfigured =>
              'An offline PIN is already set. Change it instead.',
            PosOfflinePinSetupResult.notVerified =>
              'This cashier is not verified right now. Reconnect and verify '
                  'online before setting a PIN.',
          };
        });
        return;
      }
      final result = await controller.changePin(
        currentPin: current,
        newPin: newPin,
      );
      if (!mounted) return;
      if (result == PosOfflinePinChangeResult.changed) {
        setState(() => _busy = false);
        Navigator.of(context).pop(true);
        return;
      }
      setState(() {
        _error = _changeError(controller, result);
      });
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not save the offline PIN. Try again.');
      }
    } finally {
      if (mounted && _busy) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _resetOnline() async {
    if (_busy) return;
    final validation = _validateNewPin();
    if (validation != null) {
      setState(() => _error = validation);
      return;
    }
    final newPin = _newPin.text.trim();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await Future<void>.delayed(const Duration(milliseconds: 50));
      if (!mounted) return;
      final result = await widget.controller.resetPinOnline(newPin);
      if (!mounted) return;
      if (result == PosOfflinePinChangeResult.changed) {
        setState(() => _busy = false);
        Navigator.of(context).pop(true);
        return;
      }
      setState(() {
        _error = result == PosOfflinePinChangeResult.notVerified
            ? 'Reconnect to the internet and verify this cashier again before '
                  'resetting the PIN.'
            : _changeError(widget.controller, result);
      });
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not reset the offline PIN. Try again.');
      }
    } finally {
      if (mounted && _busy) {
        setState(() => _busy = false);
      }
    }
  }

  String? _changeError(
    PosOfflineLeaseController controller,
    PosOfflinePinChangeResult result,
  ) => switch (result) {
    PosOfflinePinChangeResult.changed => null,
    PosOfflinePinChangeResult.invalidPin => 'Use 4 to 6 digits.',
    PosOfflinePinChangeResult.wrongCurrentPin =>
      'Current PIN is incorrect. '
          '${controller.pinAttemptsRemaining} '
          '${controller.pinAttemptsRemaining == 1 ? 'attempt' : 'attempts'} '
          'remaining.',
    PosOfflinePinChangeResult.lockedOut =>
      'Too many attempts. Wait a minute before trying again.',
    PosOfflinePinChangeResult.notConfigured =>
      'No offline PIN is set for this device.',
    PosOfflinePinChangeResult.notVerified =>
      'Verify online before changing the offline PIN.',
  };

  Widget _pinField(
    TextEditingController controller,
    String label, {
    required bool enabled,
    required TextInputAction textInputAction,
    required ValueChanged<String>? onSubmitted,
    Key? key,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextField(
        key: key,
        controller: controller,
        enabled: enabled,
        obscureText: true,
        keyboardType: TextInputType.number,
        textInputAction: textInputAction,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        maxLength: PosOfflineLeaseController.maxPinLength,
        onSubmitted: onSubmitted,
        decoration: InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          counterText: '',
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final changing = widget.controller.pinConfigured;
    return PopScope(
      canPop: !_busy,
      child: AlertDialog(
        title: Text(changing ? 'Change offline PIN' : 'Set offline PIN'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                changing
                    ? 'Enter your current PIN, then choose a new offline PIN.'
                    : 'Choose a 4 to 6 digit PIN to unlock the POS when this '
                          'device has no internet. Only a salted hash is stored '
                          'on this device.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 12),
              if (_error case final String error) ...[
                PosErrorBanner(error),
                const SizedBox(height: 12),
              ],
              if (changing)
                _pinField(
                  _currentPin,
                  'Current PIN',
                  key: const ValueKey('pos-pin-current-field'),
                  enabled: !_busy,
                  textInputAction: TextInputAction.next,
                  onSubmitted: null,
                ),
              _pinField(
                _newPin,
                changing ? 'New PIN' : 'PIN',
                key: const ValueKey('pos-pin-new-field'),
                enabled: !_busy,
                textInputAction: TextInputAction.next,
                onSubmitted: null,
              ),
              _pinField(
                _confirmPin,
                'Confirm PIN',
                key: const ValueKey('pos-pin-confirm-field'),
                enabled: !_busy,
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => _submit(),
              ),
              if (changing)
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton(
                    key: const ValueKey('pos-pin-reset-online-button'),
                    onPressed: _busy ? null : _resetOnline,
                    child: const Text('Forgot current PIN? Reset online'),
                  ),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: _busy ? null : () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const ValueKey('pos-pin-save-button'),
            onPressed: _busy ? null : _submit,
            child: _busy
                ? const PosBusy(size: 16)
                : Text(changing ? 'Change PIN' : 'Set PIN'),
          ),
        ],
      ),
    );
  }
}
