/**
 * Languages are detected from file names only. DevTally never opens your files.
 * Format: language -> space-separated extensions.
 */
const EXTENSIONS = {
    TypeScript: 'ts tsx mts cts',
    JavaScript: 'js jsx mjs cjs',
    Python: 'py pyi pyw',
    'Jupyter Notebook': 'ipynb',
    Java: 'java',
    Kotlin: 'kt kts',
    Scala: 'scala sc',
    Groovy: 'groovy gradle',
    Go: 'go',
    Rust: 'rs',
    C: 'c h',
    'C++': 'cpp cc cxx hpp hh hxx',
    'C#': 'cs csx',
    'F#': 'fs fsx fsi',
    'Visual Basic': 'vb',
    'Objective-C': 'm mm',
    Swift: 'swift',
    Dart: 'dart',
    Ruby: 'rb rake gemspec',
    PHP: 'php',
    Perl: 'pl pm',
    Lua: 'lua',
    R: 'r rmd',
    Julia: 'jl',
    Haskell: 'hs lhs',
    Elixir: 'ex exs',
    Erlang: 'erl hrl',
    Clojure: 'clj cljs cljc edn',
    OCaml: 'ml mli',
    Elm: 'elm',
    Zig: 'zig',
    Nim: 'nim',
    Crystal: 'cr',
    Solidity: 'sol',
    Assembly: 'asm s',
    Fortran: 'f90 f95 f03',
    WebAssembly: 'wat wast',
    Shell: 'sh bash zsh fish',
    PowerShell: 'ps1 psm1 psd1',
    Batch: 'bat cmd',
    SQL: 'sql',
    GraphQL: 'graphql gql',
    'Protocol Buffers': 'proto',
    Prisma: 'prisma',
    HTML: 'html htm',
    CSS: 'css',
    SCSS: 'scss sass',
    Less: 'less',
    Vue: 'vue',
    Svelte: 'svelte',
    Astro: 'astro',
    GLSL: 'glsl vert frag wgsl hlsl',
    Terraform: 'tf tfvars',
    Nix: 'nix',
    Markdown: 'md mdx markdown',
    reStructuredText: 'rst',
    TeX: 'tex bib',
    JSON: 'json jsonc json5',
    YAML: 'yml yaml',
    TOML: 'toml',
    XML: 'xml xsd xsl svg',
    INI: 'ini cfg',
    CSV: 'csv tsv',
};
const FILENAMES = {
    dockerfile: 'Docker',
    containerfile: 'Docker',
    makefile: 'Makefile',
    gnumakefile: 'Makefile',
    'cmakelists.txt': 'CMake',
    gemfile: 'Ruby',
    rakefile: 'Ruby',
    jenkinsfile: 'Groovy',
    'go.mod': 'Go',
};
const GENERATED = new Set([
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lock',
    'cargo.lock',
    'poetry.lock',
    'uv.lock',
    'composer.lock',
    'gemfile.lock',
    'go.sum',
]);
const byExtension = new Map();
for (const [language, extensions] of Object.entries(EXTENSIONS)) {
    for (const ext of extensions.split(' '))
        byExtension.set(ext, language);
}
/** Returns null for unknown file types and for generated lock files. */
export function detectLanguage(path) {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    if (GENERATED.has(name))
        return null;
    const known = FILENAMES[name];
    if (known)
        return known;
    if (name.startsWith('dockerfile.'))
        return 'Docker';
    const dot = name.lastIndexOf('.');
    return dot <= 0 ? null : (byExtension.get(name.slice(dot + 1)) ?? null);
}
