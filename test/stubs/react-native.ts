export const Platform = {
	OS: 'ios',
	Version: '17.0',
	isPad: false,
	constants: {
		Brand: 'Apple',
		Model: 'iPhone',
		systemName: 'iOS',
	},
};

export const Dimensions = {
	get: () => ({width: 390, height: 844}),
};

export const PixelRatio = {
	get: () => 2,
};

export const View = 'View';
export const Image = 'Image';
