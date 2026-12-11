import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const SDK_VERSION_PATTERN = /^v(\d+)\.(\d+)-(\d+)-g([0-9a-f]+)$/;
const PIN_URL_PATTERN = /\/production\/([^/]+)\/wme-sdk-typings\.tgz$/;
const ENTRY_NOT_FOUND_MESSAGE = 'wme-sdk-typings entry not found in package.json';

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
    if (!match || !isValidSdkVersion(match[1])) {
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
        if (partsA[4] === partsB[4]) {
            return 0;
        }
        return partsA[4] < partsB[4] ? -1 : 1;
    }
    if (a === b) {
        return 0;
    }
    return a < b ? -1 : 1;
}

export function replaceTypingsUrl(packageJsonText, newUrl) {
    const entryPattern = /("wme-sdk-typings"\s*:\s*")[^"]*(")/;
    if (!entryPattern.test(packageJsonText)) {
        throw new Error(ENTRY_NOT_FOUND_MESSAGE);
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
    const oldLines = meaningfulLines(oldText);
    const newLines = meaningfulLines(newText);

    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
        prefix += 1;
    }
    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
        oldEnd -= 1;
        newEnd -= 1;
    }
    const oldMiddle = oldLines.slice(prefix, oldEnd);
    const newMiddle = newLines.slice(prefix, newEnd);
    const width = newMiddle.length + 1;
    const lengths = new Uint32Array((oldMiddle.length + 1) * width);
    for (let i = oldMiddle.length - 1; i >= 0; i -= 1) {
        for (let j = newMiddle.length - 1; j >= 0; j -= 1) {
            lengths[i * width + j] =
                oldMiddle[i] === newMiddle[j]
                    ? lengths[(i + 1) * width + j + 1] + 1
                    : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
        }
    }

    const diffLines = [];
    let oldIndex = 0;
    let newIndex = 0;
    while (oldIndex < oldMiddle.length || newIndex < newMiddle.length) {
        if (oldIndex < oldMiddle.length && newIndex < newMiddle.length && oldMiddle[oldIndex] === newMiddle[newIndex]) {
            oldIndex += 1;
            newIndex += 1;
        } else if (
            newIndex < newMiddle.length &&
            (oldIndex >= oldMiddle.length ||
                lengths[oldIndex * width + newIndex + 1] > lengths[(oldIndex + 1) * width + newIndex])
        ) {
            diffLines.push(`+ ${newMiddle[newIndex]}`);
            newIndex += 1;
        } else {
            diffLines.push(`- ${oldMiddle[oldIndex]}`);
            oldIndex += 1;
        }
    }
    return diffLines;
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

const LATEST_TYPINGS_URL = pinUrlForVersion('latest');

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

function assertManifestsClean(repoRoot) {
    const dirtyCheck = spawnSync('git', ['status', '--porcelain', '--', 'package.json', 'package-lock.json'], {
        cwd: repoRoot,
        encoding: 'utf8',
    });
    if (dirtyCheck.error || dirtyCheck.status !== 0) {
        throw new Error('Could not run git status. Run this command inside a git clone.');
    }
    if (dirtyCheck.stdout.trim().length > 0) {
        throw new Error(
            `Uncommitted changes in package.json or package-lock.json:\n${dirtyCheck.stdout}Commit or revert them first, then run again.`,
        );
    }
}

async function printDeclarationDiff(currentVersion, targetVersion, targetBuffer) {
    const currentBuffer = await downloadBuffer(pinUrlForVersion(currentVersion));
    const diffLines = declarationDiffLines(
        readTarballMember(currentBuffer, 'package/index.d.ts'),
        readTarballMember(targetBuffer, 'package/index.d.ts'),
    );
    console.log(`Typings declaration diff (${currentVersion} -> ${targetVersion}):`);
    if (diffLines.length === 0) {
        console.log('(no declaration changes)');
    } else {
        for (const line of diffLines) {
            console.log(line);
        }
    }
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

    assertManifestsClean(repoRoot);

    const packageJsonPath = join(repoRoot, 'package.json');
    const packageLockPath = join(repoRoot, 'package-lock.json');
    const packageJsonText = readFileSync(packageJsonPath, 'utf8');
    const packageJson = JSON.parse(packageJsonText);
    const currentUrl = packageJson.devDependencies?.['wme-sdk-typings'];
    if (!currentUrl) {
        throw new Error(ENTRY_NOT_FOUND_MESSAGE);
    }
    const lockText = readFileSync(packageLockPath, 'utf8');
    const lockVersion = JSON.parse(lockText).packages?.['node_modules/wme-sdk-typings']?.version || null;
    const currentVersion = versionFromPinUrl(currentUrl) ?? lockVersion;

    let targetVersion = explicitVersion || null;
    let targetBuffer;
    if (explicitVersion) {
        targetBuffer = await downloadBuffer(pinUrlForVersion(targetVersion));
    } else {
        targetBuffer = await downloadBuffer(LATEST_TYPINGS_URL);
    }
    const internalVersion = versionInsideTarball(targetBuffer);
    if (!explicitVersion) {
        targetVersion = internalVersion;
        if (!isValidSdkVersion(targetVersion)) {
            throw new Error(`Latest typings tarball reported an unexpected version: ${targetVersion}`);
        }
    }
    if (internalVersion !== targetVersion) {
        throw new Error(
            `Typings tarball for ${targetVersion} reports version ${internalVersion}. Nothing was changed.`,
        );
    }

    if (versionFromPinUrl(currentUrl) === targetVersion && lockVersion === targetVersion) {
        console.log(`Already at ${targetVersion}. Nothing to do.`);
        return;
    }

    if (currentVersion && compareSdkVersions(targetVersion, currentVersion) < 0) {
        console.log(`Warning: downgrading WME SDK typings from ${currentVersion} to ${targetVersion}.`);
    }

    if (currentVersion && currentVersion !== targetVersion) {
        await printDeclarationDiff(currentVersion, targetVersion, targetBuffer);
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
