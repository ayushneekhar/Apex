# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated & worklets & gesture handler & screens
-keep class com.swmansion.reanimated.** { *; }
-keep class com.swmansion.worklets.** { *; }
-keep class com.swmansion.gesturehandler.** { *; }
-keep class com.swmansion.rnscreens.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }
-keep class com.facebook.react.viewmanagers.** { *; }
-keep class com.facebook.jni.** { *; }

# @shopify/react-native-skia (JNI entry points)
-keep class com.shopify.reactnative.skia.** { *; }

# Nitro Modules, Nitro OTA, and Nitro Haptics (fbjni / JSI hybrid objects)
-keep class com.margelo.nitro.** { *; }
-keep class com.haptics.** { *; }

# Expo Modules (SQLite, Location, Notifications, SecureStore, FileSystem, CrispHaptics, etc.)
-keep class expo.modules.** { *; }
-keep class com.neekhar.apex.** { *; }

# react-native-keyboard-controller
-keep class com.reactnativekeyboardcontroller.** { *; }
-keep class java.com.reactnativekeyboardcontroller.** { *; }

# Preserve JNI native methods and @Keep annotations
-keepclasseswithmembernames class * {
    native <methods>;
}
-keep @androidx.annotation.Keep class * { *; }
-keepclassmembers class * {
    @androidx.annotation.Keep *;
}

# Add any project specific keep options here:
