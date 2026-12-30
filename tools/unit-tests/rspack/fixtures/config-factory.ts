import { defineConfig, type ConfigFactory } from '../../../../npm-packages/meteor-rspack';

declare const factory: ConfigFactory;

defineConfig((env, argv) => {
  // A 3.0 caller can still invoke the factory without the new helper.
  const { configureNativeAddonExternalization, ...previousEnv } = env;
  return {
    ...factory(previousEnv, argv),
    ...configureNativeAddonExternalization({ enabled: true }),
  };
});
