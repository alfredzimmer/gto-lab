const nextJest = require("next/jest");

const createJestConfig = nextJest({
  dir: "./",
});

const customJestConfig = {
  setupFilesAfterEnv: ["<rootDir>/jest.setup.js"],
  testEnvironment: "jest-environment-jsdom",
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  testMatch: ["**/__tests__/**/*.[jt]s?(x)", "**/?(*.)+(spec|test).[jt]s?(x)"],
  // e2e/ holds Playwright tests (pnpm test:e2e), not Jest ones.
  testPathIgnorePatterns: ["/node_modules/", "<rootDir>/e2e/"],
};

module.exports = createJestConfig(customJestConfig);
