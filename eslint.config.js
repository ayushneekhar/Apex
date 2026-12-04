// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@expo/vector-icons',
              message:
                'Use a deep import (e.g. "@expo/vector-icons/Ionicons") to avoid bundling ~7MB of unused icon fonts into OTA updates.',
            },
            {
              name: '@expo-google-fonts/unbounded',
              message:
                'Use deep weight imports (e.g. "@expo-google-fonts/unbounded/400Regular") to avoid bundling unused font weights.',
            },
          ],
        },
      ],
    },
  },
]);
