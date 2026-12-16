module.exports = {
  testEnvironment: 'node', // Устанавливаем окружение Node.js
  testMatch: [
    '**/tests/unit/**/*.test.js',
    '**/tests/integration/**/*.integration.js',
    "**/tests/modbusRTU/**/*.test.js"
  ],
  collectCoverageFrom: [
    'services/**/*.js',
    'classes/**/*.js',
    'modBus/**/*.js'
  ],
  clearMocks: true,
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'clover'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
  moduleNameMapper: {
    '^services/(.*)$': '<rootDir>/services/$1',
    '^classes/(.*)$': '<rootDir>/classes/$1'
  },
  testPathIgnorePatterns: [
    '/node_modules/',
    '/coverage/'
  ]
};
  