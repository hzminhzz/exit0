import './polyfill'
import { Platform } from 'react-native'
import { registerWidgetTaskHandler } from 'react-native-android-widget'
import { widgetTaskHandler } from './widgets/widget-task-handler'

if (Platform.OS === 'android') {
  registerWidgetTaskHandler(widgetTaskHandler)
}

import 'expo-router/entry'
