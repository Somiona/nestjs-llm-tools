import type { Config } from "jest";
import { createDefaultEsmPreset } from "ts-jest";

const config: Config = {
  rootDir: ".",
  roots: ["<rootDir>/tests"],
  testMatch: ["**/*.spec.ts"],
  testEnvironment: "node",
  clearMocks: true,
  collectCoverage: true,
  collectCoverageFrom: ["lib/**/*.ts", "!lib/**/index.ts", "!lib/core/types.ts"],
  coverageDirectory: "coverage",
  coverageProvider: "v8",
  ...createDefaultEsmPreset(),
};

export default config;
