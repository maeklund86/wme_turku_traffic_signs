import { beforeAll, describe, expect, it } from "vite-plus/test";

// This repo's tsconfig deliberately has no Node types (types: ["tampermonkey"]).
// The update script is plain Node .mjs, so this test loads it and the Node
// builtins it needs through variable-specifier dynamic imports and describes
// the used surface locally. That keeps the script byte-identical to the copy
// in wme_rpp_visualizer without adding an @types/node dependency for one test.

interface BufferInstance extends Uint8Array {
  write(value: string, offset: number, encoding: string): number;
}

interface BufferConstructor {
  from(value: string, encoding: string): BufferInstance;
  alloc(size: number): BufferInstance;
  concat(chunks: BufferInstance[]): BufferInstance;
}

interface UpdateSdkScript {
  compareSdkVersions(a: string, b: string): number;
  declarationDiffLines(oldText: string, newText: string): string[];
  isValidSdkVersion(value: string): boolean;
  pinUrlForVersion(version: string): string;
  readTarballMember(buffer: BufferInstance, memberName: string): string;
  removeTypingsLockEntry(lockText: string): string;
  replaceTypingsUrl(packageJsonText: string, newUrl: string): string;
  versionFromPinUrl(url: string): string | null;
}

let BufferImpl: BufferConstructor;
let gzipSyncImpl: (input: BufferInstance) => BufferInstance;
let sdk: UpdateSdkScript;

beforeAll(async () => {
  const bufferSpecifier = "node:buffer";
  const zlibSpecifier = "node:zlib";
  const scriptSpecifier = "../scripts/update-wme-sdk-typings.mjs";
  const bufferModule = (await import(bufferSpecifier)) as unknown as { Buffer: BufferConstructor };
  const zlibModule = (await import(zlibSpecifier)) as unknown as {
    gzipSync(input: Uint8Array): Uint8Array;
  };
  BufferImpl = bufferModule.Buffer;
  gzipSyncImpl = (input) => zlibModule.gzipSync(input) as BufferInstance;
  sdk = (await import(scriptSpecifier)) as unknown as UpdateSdkScript;
});

function buildTarGz(members: Array<[string, string] | [string, string, string]>): BufferInstance {
  const chunks: BufferInstance[] = [];
  for (const [name, content, prefix] of members) {
    const data = BufferImpl.from(content, "utf8");
    const header = BufferImpl.alloc(512);
    header.write(name, 0, "utf8");
    if (prefix) {
      header.write(prefix, 345, "utf8");
    }
    header.write(data.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
    header.write("0", 156, "ascii");
    chunks.push(header, data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding > 0) {
      chunks.push(BufferImpl.alloc(padding));
    }
  }
  chunks.push(BufferImpl.alloc(1024));
  return gzipSyncImpl(BufferImpl.concat(chunks));
}

describe("pinned typings URL", () => {
  it("builds the immutable versioned URL for a typings version", () => {
    expect(sdk.pinUrlForVersion("v2.382-8-g2fdf5cd1cc")).toBe(
      "https://web-assets.waze.com/wme_sdk_docs/production/v2.382-8-g2fdf5cd1cc/wme-sdk-typings.tgz",
    );
  });

  it("reads the version back from a versioned URL", () => {
    expect(
      sdk.versionFromPinUrl(
        "https://web-assets.waze.com/wme_sdk_docs/production/v2.378-6-g016d6916f4/wme-sdk-typings.tgz",
      ),
    ).toBe("v2.378-6-g016d6916f4");
  });

  it("returns null for the moving latest URL", () => {
    expect(
      sdk.versionFromPinUrl(
        "https://web-assets.waze.com/wme_sdk_docs/production/latest/wme-sdk-typings.tgz",
      ),
    ).toBeNull();
  });

  it("returns null for a segment that is not a typings version", () => {
    expect(
      sdk.versionFromPinUrl(
        "https://web-assets.waze.com/wme_sdk_docs/production/bogus/wme-sdk-typings.tgz",
      ),
    ).toBeNull();
  });

  it("accepts only full Waze typings version strings", () => {
    expect(sdk.isValidSdkVersion("v2.382-8-g2fdf5cd1cc")).toBe(true);
    expect(sdk.isValidSdkVersion("latest")).toBe(false);
    expect(sdk.isValidSdkVersion("2.382")).toBe(false);
    expect(sdk.isValidSdkVersion("v2.382")).toBe(false);
    expect(sdk.isValidSdkVersion("../../etc/passwd")).toBe(false);
  });

  it("orders typings versions by their numeric parts", () => {
    expect(sdk.compareSdkVersions("v2.382-8-g2fdf5cd1cc", "v2.378-6-g016d6916f4")).toBeGreaterThan(0);
    expect(sdk.compareSdkVersions("v2.378-6-g016d6916f4", "v2.382-8-g2fdf5cd1cc")).toBeLessThan(0);
    expect(sdk.compareSdkVersions("v2.382-8-g2fdf5cd1cc", "v2.382-8-g2fdf5cd1cc")).toBe(0);
    expect(sdk.compareSdkVersions("v2.382-8-g0000000", "v2.382-8-g2fdf5cd1cc")).toBeLessThan(0);
  });

  it("replaces only the typings URL text in package.json", () => {
    const before = `{
  "devDependencies": {
    "wme-sdk-typings": "https://web-assets.waze.com/wme_sdk_docs/production/v2.378-6-g016d6916f4/wme-sdk-typings.tgz"
  }
}
`;
    const after = `{
  "devDependencies": {
    "wme-sdk-typings": "https://web-assets.waze.com/wme_sdk_docs/production/v2.382-8-g2fdf5cd1cc/wme-sdk-typings.tgz"
  }
}
`;
    expect(sdk.replaceTypingsUrl(before, sdk.pinUrlForVersion("v2.382-8-g2fdf5cd1cc"))).toBe(after);
  });

  it("fails when package.json has no typings entry", () => {
    expect(() =>
      sdk.replaceTypingsUrl('{\n  "devDependencies": {}\n}\n', sdk.pinUrlForVersion("v2.382-8-g2fdf5cd1cc")),
    ).toThrow("wme-sdk-typings entry not found in package.json");
  });
});

describe("typings lock entry removal", () => {
  it("removes only the typings entry and keeps the lockfile formatting", () => {
    const before = `{
  "name": "demo",
  "lockfileVersion": 3,
  "packages": {
    "node_modules/vite-plus": {
      "version": "1.4.0"
    },
    "node_modules/wme-sdk-typings": {
      "version": "v2.378-6-g016d6916f4",
      "resolved": "https://web-assets.waze.com/wme_sdk_docs/production/v2.378-6-g016d6916f4/wme-sdk-typings.tgz",
      "dev": true
    }
  }
}
`;
    const after = `{
  "name": "demo",
  "lockfileVersion": 3,
  "packages": {
    "node_modules/vite-plus": {
      "version": "1.4.0"
    }
  }
}
`;
    expect(sdk.removeTypingsLockEntry(before)).toBe(after);
  });

  it("keeps four-space indentation when the lockfile uses it", () => {
    const before = `{
    "name": "demo",
    "packages": {
        "node_modules/wme-sdk-typings": {
            "version": "v2.378-6-g016d6916f4"
        }
    }
}
`;
    const after = `{
    "name": "demo",
    "packages": {}
}
`;
    expect(sdk.removeTypingsLockEntry(before)).toBe(after);
  });

  it("returns the lockfile unchanged when the typings entry is already gone", () => {
    const before = `{
  "name": "demo",
  "packages": {}
}
`;
    expect(sdk.removeTypingsLockEntry(before)).toBe(before);
  });
});

describe("tarball member reading", () => {
  it("reads a named member from a gzipped tarball", () => {
    const tarball = buildTarGz([
      ["package/package.json", '{\n  "version": "v2.382-8-g2fdf5cd1cc"\n}\n'],
      ["package/index.d.ts", 'declare const READY: "ready";\n'],
    ]);
    expect(sdk.readTarballMember(tarball, "package/package.json")).toBe(
      '{\n  "version": "v2.382-8-g2fdf5cd1cc"\n}\n',
    );
    expect(sdk.readTarballMember(tarball, "package/index.d.ts")).toBe('declare const READY: "ready";\n');
  });

  it("fails when the member is not in the tarball", () => {
    const tarball = buildTarGz([["package/package.json", "{}\n"]]);
    expect(() => sdk.readTarballMember(tarball, "package/index.d.ts")).toThrow(
      "tarball member not found: package/index.d.ts",
    );
  });

  it("reads a member whose name is split across the ustar prefix field", () => {
    const prefix = "package/" + "a".repeat(40);
    const tarball = buildTarGz([["index.d.ts", 'declare const READY: "ready";\n', prefix]]);
    expect(sdk.readTarballMember(tarball, `${prefix}/index.d.ts`)).toBe('declare const READY: "ready";\n');
  });
});

describe("declaration diff lines", () => {
  it("lists removed then added declaration lines, ignoring blank lines", () => {
    const before = '\tdeclare const READY: "ready";\n\tdeclare const OLD: "old";\n\n\tdeclare const SAME: "same";\n';
    const after = '\tdeclare const READY: "ready";\n\tdeclare const SAME: "same";\n\tdeclare const NEW: "new";\n';
    expect(sdk.declarationDiffLines(before, after)).toEqual([
      '- declare const OLD: "old";',
      '+ declare const NEW: "new";',
    ]);
  });

  it("returns no lines when the declarations are unchanged", () => {
    const text = 'declare const READY: "ready";\n';
    expect(sdk.declarationDiffLines(text, text)).toEqual([]);
  });

  it("reports reordered declarations instead of calling them unchanged", () => {
    const before = 'declare const FIRST: "first";\ndeclare const SECOND: "second";\n';
    const after = 'declare const SECOND: "second";\ndeclare const FIRST: "first";\n';
    expect(sdk.declarationDiffLines(before, after)).toEqual([
      '- declare const FIRST: "first";',
      '+ declare const FIRST: "first";',
    ]);
  });
});
