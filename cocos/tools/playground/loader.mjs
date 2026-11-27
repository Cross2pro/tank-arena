/**
 * Node.js ESM 加载钩子（基于 Cocos 内置 TypeScript 5.8）：
 *  1. 把 `import ... from 'cc'` 重定向到无头垫片 cc-shim.mjs
 *  2. 为 assets/scripts 下无后缀的 TypeScript 相对导入自动补全 .ts 后缀
 *  3. 用 Cocos 内置 typescript.transpileModule 完整擦除类型与非 `import type` 的类型导入
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TSC_BIN } from '../release/lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CC_SHIM_URL = pathToFileURL(path.join(__dirname, 'cc-shim.mjs')).href;

const require = createRequire(import.meta.url);
const tsPkgPath = path.resolve(path.dirname(TSC_BIN), '..');
const ts = require(tsPkgPath);

let registered = false;

export function installPlaygroundHooks() {
    if (registered) return;
    registered = true;
    registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === 'cc') {
                return { url: CC_SHIM_URL, shortCircuit: true };
            }
            if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
                const parentPath = fileURLToPath(context.parentURL);
                const baseDir = path.dirname(parentPath);
                const candidate = path.resolve(baseDir, specifier);
                if (!path.extname(specifier)) {
                    if (fs.existsSync(candidate + '.ts')) {
                        return { url: pathToFileURL(candidate + '.ts').href, shortCircuit: true };
                    }
                    if (fs.existsSync(path.join(candidate, 'index.ts'))) {
                        return { url: pathToFileURL(path.join(candidate, 'index.ts')).href, shortCircuit: true };
                    }
                }
            }
            return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
            if (url.endsWith('.ts')) {
                const filePath = fileURLToPath(url);
                const source = fs.readFileSync(filePath, 'utf8');
                const out = ts.transpileModule(source, {
                    fileName: filePath,
                    compilerOptions: {
                        module: ts.ModuleKind.ESNext,
                        target: ts.ScriptTarget.ES2022,
                        importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
                        verbatimModuleSyntax: false,
                        experimentalDecorators: true,
                    },
                });
                return {
                    format: 'module',
                    source: out.outputText,
                    shortCircuit: true,
                };
            }
            return nextLoad(url, context);
        },
    });
}
