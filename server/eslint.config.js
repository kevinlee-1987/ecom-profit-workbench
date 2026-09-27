// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// 金额字段名的后缀：这些字段禁止用 parseFloat / Number 转成 number（宪章原则 III）
const MONEY_NAME = '/(Amount|Income|Cost|Spend|Gmv|Profit|Rate)$/';

export default tseslint.config(
  { ignores: ['node_modules/**', 'dist/**', 'coverage/**', 'src/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/profit/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: `CallExpression[callee.name=/^(parseFloat|Number)$/][arguments.0.name=${MONEY_NAME}]`,
          message: '金额字段不能转成 number，请使用 Decimal（宪章原则 III）',
        },
        {
          selector: `CallExpression[callee.name=/^(parseFloat|Number)$/][arguments.0.property.name=${MONEY_NAME}]`,
          message: '金额字段不能转成 number，请使用 Decimal（宪章原则 III）',
        },
      ],
    },
  },
);
