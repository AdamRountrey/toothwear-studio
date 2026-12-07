import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const work=resolve('.tmp/elastic-contact-build');
mkdirSync(work,{recursive:true});
const compiler=process.env.CLANG??'C:/Users/arountre/AppData/Local/Android/Sdk/ndk/27.0.12077973/toolchains/llvm/prebuilt/windows-x86_64/bin/clang.exe';
execFileSync(compiler,['--target=wasm32-unknown-unknown','-O3','-ffp-contract=off','-fno-builtin','-nostdlib',
  '-Wl,--no-entry','-Wl,--allow-undefined','-Wl,-z,stack-size=1048576','-Wl,--export-memory','-Wl,--export=__heap_base',
  '-Wl,--export=elasticInfluence','-Wl,--export=elasticSolve',
  'src/wear/elasticContactPatch.c','-o','src/wear/elasticContact.wasm'],
  {windowsHide:true,stdio:'inherit',env:{...process.env,TMP:work,TEMP:work,TMPDIR:work}});
console.log('Built src/wear/elasticContact.wasm');
