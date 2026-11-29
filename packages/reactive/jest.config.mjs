export default {
	preset: "ts-jest",
	transform: {
		"^.+\\.(ts|tsx)?$": [
			"ts-jest",
			{
				tsconfig: {
					rootDir: ".",
					noUnusedLocals: false,
					noUnusedParameters: false
				}
			}
		],
		"^.+\\.(js|jsx)$": "babel-jest"
	},
	testRegex: "(/__tests__/.*|(\\.|/)(test|spec))\\.(jsx?|tsx?)$",
	moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
	moduleNameMapper: {
		"^@/(.*)$": "<rootDir>/src/$1",
		"^@quick-threejs/utils$": "<rootDir>/../../shared/utils/src/main.ts"
	}
};
