export async function compileClassicScript(code, filename) {
  const { transformAsync } = await import('@babel/core');
  const { default: presetEnv } = await import('@babel/preset-env');
  const result = await transformAsync(code, {
    filename,
    sourceType: 'script',
    configFile: false,
    babelrc: false,
    presets: [[presetEnv, { targets: { ie: '11' }, modules: false }]],
    comments: true,
  });
  return result.code;
}
