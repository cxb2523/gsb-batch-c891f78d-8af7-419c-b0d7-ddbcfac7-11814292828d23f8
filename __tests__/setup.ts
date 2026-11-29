import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () => {
	let store: Record<string, string> = {};
	return {
		__esModule: true,
		default: {
			getItem: jest.fn(async (key: string) => store[key] ?? null),
			setItem: jest.fn(async (key: string, value: string) => {
				store[key] = value;
			}),
		},
		__reset: () => {
			store = {};
		},
	};
});

jest.mock('react-native-uuid', () => {
	let counter = 0;
	return {
		__esModule: true,
		default: {
			v4: jest.fn(() => `uuid-${++counter}`),
		},
	};
});

const {__reset} = require('@react-native-async-storage/async-storage');

beforeEach(() => {
	__reset();
	(AsyncStorage.getItem as jest.Mock).mockClear();
	(AsyncStorage.setItem as jest.Mock).mockClear();
});
