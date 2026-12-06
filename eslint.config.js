import antfu from '@antfu/eslint-config'

export default antfu({
  typescript: true,
  vue: true,
  stylistic: {
    indent: 2,
    quotes: 'single',
    semi: false,
  },
  ignores: [
    'dist',
    '**/dist/**',
    'coverage',
    '**/coverage/**',
    '.github/release-please-config.json',
    '.github/.release-please-manifest.json',
  ],
})
