import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';

// Teach TypeScript about the jest-dom matchers registered in test-setup.ts.
declare module 'vitest' {
  interface Assertion<T = any> extends TestingLibraryMatchers<unknown, T> {}
  interface AsymmetricMatchersContaining extends TestingLibraryMatchers<unknown, any> {}
}
