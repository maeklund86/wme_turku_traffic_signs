import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const SDK_VERSION_PATTERN = /^v(\d+)\.(\d+)-(\d+)-g[0-9a-f]+$/;
const PIN_URL_PATTERN = /\/production\/([^/]+)\/wme-sdk-typings\.tgz$/;

export function isValidSdkVersion(value) {
    return typeof value === 'string' && SDK_VERSION_PATTERN.test(value);
}

export function pinUrlForVersion(version) {
    return `https://web-assets.waze.com/wme_sdk_docs/production/${version}/wme-sdk-typings.tgz`;
}

export function versionFromPinUrl(url) {
    if (typeof url !== 'string') {
        return null;
    }
    const match = url.match(PIN_URL_PATTERN);
    if (!match || match[1] === 'latest') {
        return null;
    }
    return match[1];
}

export function compareSdkVersions(a, b) {
    const partsA = String(a).match(SDK_VERSION_PATTERN);
    const partsB = String(b).match(SDK_VERSION_PATTERN);
    if (partsA && partsB) {
        for (let index = 1; index <= 3; index += 1) {
            const diff = Number(partsA[index]) - Number(partsB[index]);
            if (diff !== 0) {
                return diff;
            }
        }
        return 0;
    }
    if (a === b) {
        return 0;
    }
    return a < b ? -1 : 1;
}

export function replaceTypingsUrl(packageJsonText, newUrl) {
    const entryPattern = /("wme-sdk-typings"\s*:\s*")[^"]*(")/;
    if (!entryPattern.test(packageJsonText)) {
        throw new Error('wme-sdk-typings entry not found in package.json');
    }
    return packageJsonText.replace(entryPattern, `$1${newUrl}$2`);
}

function tarHeaderText(header, start, length) {
    return header
        .subarray(start, start + length)
        .toString('utf8')
        .replace(/\0.*$/s, '');
}

export function readTarballMember(buffer, memberName) {
    const tar = gunzipSync(buffer);
    let offset = 0;
    while (offset + 512 <= tar.length) {
        const header = tar.subarray(offset, offset + 512);
        if (header.every((byte) => byte === 0)) {
            break;
        }
        const name = tarHeaderText(header, 0, 100).replace(/^\.\//, '');
        const prefix = tarHeaderText(header, 345, 155).replace(/^\.\//, '');
        const fullName = prefix ? `${prefix}/${name}` : name;
        const size = Number.parseInt(tarHeaderText(header, 124, 12).trim(), 8) || 0;
        const dataStart = offset + 512;
        if (fullName === memberName) {
            return tar.subarray(dataStart, dataStart + size).toString('utf8');
        }
        offset = dataStart + Math.ceil(size / 512) * 512;
    }
    throw new Error(`tarball member not found: ${memberName}`);
}

export function declarationDiffLines(oldText, newText) {
    const meaningfulLines = (text) =>
        text
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
    const countLines = (lines) => {
        const counts = new Map();
        for (const line of lines) {
            counts.set(line, (counts.get(line) || 0) + 1);
        }
        return counts;
    };
    const takeUnmatched = (lines, otherCounts) => {
        const remaining = new Map(otherCounts);
        const unmatched = [];
        for (const line of lines) {
            const count = remaining.get(line) || 0;
            if (count > 0) {
                remaining.set(line, count - 1);
            } else {
                unmatched.push(line);
            }
        }
        return unmatched;
    };
    const oldLines = meaningfulLines(oldText);
    const newLines = meaningfulLines(newText);
    const removed = takeUnmatched(oldLines, countLines(newLines));
    const added = takeUnmatched(newLines, countLines(oldLines));
    return [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)];
}

export function removeTypingsLockEntry(lockText) {
    const lock = JSON.parse(lockText);
    if (!lock.packages || !('node_modules/wme-sdk-typings' in lock.packages)) {
        return lockText;
    }
    delete lock.packages['node_modules/wme-sdk-typings'];
    const indentMatch = lockText.match(/\n( +)"/);
    const indent = indentMatch ? indentMatch[1].length : 2;
    const rendered = JSON.stringify(lock, null, indent);
    return lockText.endsWith('\n') ? `${rendered}\n` : rendered;
}

const LATEST_TYPINGS_URL = 'https://web-assets.waze.com/wme_sdk_docs/production/latest/wme-sdk-typings.tgz';
const MAX_DIFF_LINES_TO_PRINT = 200;

function npmBinaryName() {
    return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function runCommand(command, args, repoRoot, extraEnv = {}) {
    const result = spawnSync(command, args, {
        cwd: repoRoot,
        env: { ...process.env, ...extraEnv },
        stdio: 'inherit',
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
    }
}

async function downloadBuffer(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
}

function versionInsideTarball(buffer) {
    return JSON.parse(readTarballMember(buffer, 'package/package.json')).version;
}

export async function main(argv = process.argv.slice(2)) {
    const repoRoot = process.cwd();
    if (argv.length > 1) {
        throw new Error('Usage: npm run update-sdk -- [typings-version]');
    }
    const explicitVersion = argv[0];
    if (explicitVersion !== undefined && !isValidSdkVersion(explicitVersion)) {
        throw new Error(`Invalid typings version: ${explicitVersion}`);
    }

    const dirtyCheck = spawnSync('git', ['status', '--porcelain', '--', 'package.json', 'package-lock.json'], {
        cwd: repoRoot,
        encoding: 'utf8',
    });
    if (dirtyCheck.error) {
        throw new Error('Could not run git status. Run this command inside a git clone.');
    }
    if (dirtyCheck.stdout.trim().length > 0) {
        throw new Error(
            `Uncommitted changes in package.json or package-lock.json:\n${dirtyCheck.stdout}Commit or revert them first, then run again.`,
        );
    }

    const packageJsonPath = join(repoRoot, 'package.json');
    const packageLockPath = join(repoRoot, 'package-lock.json');
    const packageJsonText = readFileSync(packageJsonPath, 'utf8');
    const packageJson = JSON.parse(packageJsonText);
    const currentUrl = packageJson.devDependencies?.['wme-sdk-typings'];
    if (!currentUrl) {
        throw new Error('wme-sdk-typings entry not found in package.json');
    }
    const lockText = readFileSync(packageLockPath, 'utf8');
    const lockVersion = JSON.parse(lockText).packages?.['node_modules/wme-sdk-typings']?.version || null;
    const currentVersion = versionFromPinUrl(currentUrl) ?? lockVersion;

    let targetVersion;
    let targetBuffer;
    if (explicitVersion) {
        targetVersion = explicitVersion;
        targetBuffer = await downloadBuffer(pinUrlForVersion(targetVersion));
    } else {
        targetBuffer = await downloadBuffer(LATEST_TYPINGS_URL);
        targetVersion = versionInsideTarball(targetBuffer);
        if (!isValidSdkVersion(targetVersion)) {
            throw new Error(`Latest typings tarball reported an unexpected version: ${targetVersion}`);
        }
    }
    const targetInternalVersion = versionInsideTarball(targetBuffer);
    if (targetInternalVersion !== targetVersion) {
        throw new Error(
            `Typings tarball for ${targetVersion} reports version ${targetInternalVersion}. Nothing was changed.`,
        );
    }

    if (versionFromPinUrl(currentUrl) === targetVersion) {
        console.log(`Already at ${targetVersion}. Nothing to do.`);
        return;
    }

    if (currentVersion && compareSdkVersions(targetVersion, currentVersion) < 0) {
        console.log(`Warning: downgrading WME SDK typings from ${currentVersion} to ${targetVersion}.`);
    }

    if (currentVersion && currentVersion !== targetVersion) {
        try {
            const currentBuffer = await downloadBuffer(pinUrlForVersion(currentVersion));
            const diffLines = declarationDiffLines(
                readTarballMember(currentBuffer, 'package/index.d.ts'),
                readTarballMember(targetBuffer, 'package/index.d.ts'),
            );
            console.log(`Typings declaration diff (${currentVersion} -> ${targetVersion}):`);
            if (diffLines.length === 0) {
                console.log('(no declaration changes)');
            } else {
                for (const line of diffLines.slice(0, MAX_DIFF_LINES_TO_PRINT)) {
                    console.log(line);
                }
                if (diffLines.length > MAX_DIFF_LINES_TO_PRINT) {
                    console.log(`... and ${diffLines.length - MAX_DIFF_LINES_TO_PRINT} more lines`);
                }
            }
        } catch (error) {
            console.log(`Declaration diff unavailable: ${error.message}`);
        }
    }

    writeFileSync(packageJsonPath, replaceTypingsUrl(packageJsonText, pinUrlForVersion(targetVersion)));
    writeFileSync(packageLockPath, removeTypingsLockEntry(lockText));

    try {
        runCommand(npmBinaryName(), ['install'], repoRoot);
        runCommand(npmBinaryName(), ['test'], repoRoot, { CI: 'true' });
        runCommand(npmBinaryName(), ['run', 'check'], repoRoot);
        runCommand(npmBinaryName(), ['run', 'build'], repoRoot);
    } catch (error) {
        console.error('Update did not finish. To undo the two edited files, run:');
        console.error('git checkout -- package.json package-lock.json');
        throw error;
    }

    console.log(`Updated WME SDK typings: ${currentVersion || 'unknown'} -> ${targetVersion}`);
    console.log('Before you commit or merge: load the built userscript in WME and confirm it starts.');
    console.log(`Suggested commit message: chore: update WME SDK typings pin to ${targetVersion}`);
}

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
