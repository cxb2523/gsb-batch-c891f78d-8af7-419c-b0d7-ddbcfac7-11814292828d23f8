module.exports = {
	preset: 'react-native',
	testEnvironment: 'node',
	testMatch: ['<rootDir>/__tests__/**/*.test.ts', '<rootDir>/__tests__/**/*.test.tsx'],
	setupFilesAfterEnv: ['<rootDir>/__tests__/setup.ts'],
	moduleNameMapper: {
		// The real packages depend on native modules / RN polyfills. The tests
		// only need their public runtime surface.
		'^react-native-fetch-api$': '<rootDir>/__tests__/mocks/fetch-api.ts',
		'^react-native-video$': '<rootDir>/__tests__/mocks/react-native-video.tsx',
	},
	transformIgnorePatterns: [
		'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-native-async-storage)/)',
	],
	clearMocks: true,
};
