// In-memory AsyncStorage stub. Tests can swap getItem with a gated
// implementation to keep the client-id lookup pending and observe what
// happens to events that arrive while a flush is in flight.
const store = new Map<string, string>();

type GetItem = (key: string) => Promise<string | null>;

let getItemImpl: GetItem | null = null;

export const __setGetItemImpl = (impl: GetItem | null) => {
	getItemImpl = impl;
};

export const __resetStorage = () => {
	store.clear();
	getItemImpl = null;
};

export default {
	getItem: (key: string): Promise<string | null> => {
		if (getItemImpl) {
			return getItemImpl(key);
		}
		return Promise.resolve(store.has(key) ? (store.get(key) as string) : null);
	},
	setItem: (key: string, value: string): Promise<void> => {
		store.set(key, value);
		return Promise.resolve();
	},
	removeItem: (key: string): Promise<void> => {
		store.delete(key);
		return Promise.resolve();
	},
};
