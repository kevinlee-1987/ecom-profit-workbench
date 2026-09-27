// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules/**', '.next/**', 'next-env.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }] } },
  // 看板：金额、比率只用 Decimal 字符串，禁止转成浮点数（006 T003）；图表坐标是唯一例外（TrendChart.tsx）
  {
    files: ['app/(app)/dashboard/**', 'components/dashboard/**', 'lib/dashboard/**'],
    ignores: ['components/dashboard/TrendChart.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.name='parseFloat']", message: '金额、比率不要转成浮点数，用 Decimal 字符串' },
        { selector: "CallExpression[callee.name='Number']", message: '金额、比率不要转成浮点数，用 Decimal 字符串' },
        { selector: "CallExpression[callee.object.name='Number'][callee.property.name='parseFloat']", message: '金额、比率不要转成浮点数，用 Decimal 字符串' },
      ],
    },
  },
);
