import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const work=resolve('.tmp/reduced-food-build');
mkdirSync(work,{recursive:true});
const compiler=process.env.CLANG??'C:/Users/arountre/AppData/Local/Android/Sdk/ndk/27.0.12077973/toolchains/llvm/prebuilt/windows-x86_64/bin/clang.exe';
execFileSync(compiler,['--target=wasm32-unknown-unknown','-O3','-ffp-contract=off','-fno-builtin','-nostdlib',
  '-Wl,--no-entry','-Wl,--allow-undefined','-Wl,-z,stack-size=4194304','-Wl,--export-memory','-Wl,--export=__heap_base',
  '-Wl,--export=advance','-Wl,--export=captureExposure','-Wl,--export=localResultDoubles','-Wl,--export=transportNormalProbe',
  '-Wl,--export=fractureProbe','-Wl,--export=fractureStateDoubles','-Wl,--export=fractureResultDoubles',
  '-Wl,--export=rigidLimits','-Wl,--export=rigidReactions','-Wl,--export=rigidFoodReactions',
  'src/wear/reducedFoodKernel.c','-o','src/wear/reducedFood.wasm'],
  {windowsHide:true,stdio:'inherit',env:{...process.env,TMP:work,TEMP:work,TMPDIR:work}});
console.log('Built src/wear/reducedFood.wasm');
