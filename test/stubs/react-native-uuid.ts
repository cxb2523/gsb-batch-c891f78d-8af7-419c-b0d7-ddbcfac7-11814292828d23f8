// Deterministic uuid stub so tests can tell watching ids apart.
let counter = 0;

export const __resetUuidCounter = () => {
	counter = 0;
};

export default {
	v4: () => `uuid-${++counter}`,
};
