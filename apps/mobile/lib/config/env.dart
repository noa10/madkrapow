import 'package:envied/envied.dart';

part 'env.g.dart';

@Envied(obfuscate: true)
abstract class AppEnv {
  @EnviedField(varName: 'SUPABASE_URL')
  static final String supabaseUrl = _AppEnv.supabaseUrl;

  @EnviedField(varName: 'SUPABASE_ANON_KEY')
  static final String supabaseAnonKey = _AppEnv.supabaseAnonKey;

  @EnviedField(varName: 'WEB_API_URL', defaultValue: 'https://www.madkrapow.com')
  static final String webApiUrl = _AppEnv.webApiUrl;

  @EnviedField(varName: 'STORE_LATITUDE', defaultValue: '3.1390')
  static final String storeLatitude = _AppEnv.storeLatitude;

  @EnviedField(varName: 'STORE_LONGITUDE', defaultValue: '101.6869')
  static final String storeLongitude = _AppEnv.storeLongitude;

  @EnviedField(
    varName: 'STORE_ADDRESS',
    defaultValue: '123 Thai Food Street, Kuala Lumpur, Malaysia',
  )
  static final String storeAddress = _AppEnv.storeAddress;

  /// Public GrabFood listing; used by the Grab order button.
  @EnviedField(
    varName: 'GRABFOOD_URL',
    defaultValue:
        'https://food.grab.com/my/en/restaurant/'
        'mad-krapow-ttdi-jaya-delivery/1-C36JLBD2PFD3LA',
  )
  static final String grabFoodUrl = _AppEnv.grabFoodUrl;

  @EnviedField(varName: 'GOOGLE_WEB_CLIENT_ID', defaultValue: '')
  static final String googleWebClientId = _AppEnv.googleWebClientId;

  @EnviedField(varName: 'GOOGLE_IOS_CLIENT_ID', defaultValue: '')
  static final String googleIosClientId = _AppEnv.googleIosClientId;
}
