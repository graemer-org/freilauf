// Lets plain `node` run the package's TypeScript: the sources import each other without a file
// extension (as the bundlers expect), which Node itself does not resolve.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
