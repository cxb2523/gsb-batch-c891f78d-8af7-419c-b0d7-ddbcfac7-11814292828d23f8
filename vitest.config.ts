import {defineConfig} from 'vitest/config';
import path from 'path';

// The library targets react-native, so native-only modules are aliased to
// lightweight stubs under test/stubs to make the hooks and metric classes
// runnable (and observable) in plain Node.
export default defineConfig({
	test: {
		environment: 'node',
		include: ['test/**/*.test.{ts,tsx}'],
		alias: [
			{
				find: '@react-native-async-storage/async-storage',
				replacement: path.resolve(__dirname, 'test/stubs/async-storage.ts'),
			},
			{
				find: 'react-native-fetch-api',
				replacement: path.resolve(__dirname, 'test/stubs/react-native-fetch-api.ts'),
			},
			{
				find: 'react-native-video',
				replacement: path.resolve(__dirname, 'test/stubs/react-native-video.ts'),
			},
			{
				find: 'react-native-uuid',
				replacement: path.resolve(__dirname, 'test/stubs/react-native-uuid.ts'),
			},
			{
				find: 'react-native',
				replacement: path.resolve(__dirname, 'test/stubs/react-native.ts'),
			},
		],
	},
});
