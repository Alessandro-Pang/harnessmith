import { installWithSkills } from '../installation/installation-workflow.js';
import {
  confirmSetup,
  finishInteractive,
  printInstallResults,
  printSetupGuide,
  printSetupVerification,
} from '../presentation/ui.js';
import { HarnessmithError } from '../shared/errors.js';
import { firstValueFromSetupVerification } from '../shared/first-value.js';
import type { Adapter, CliOptions, ExecuteContext, InstallResult } from '../shared/types.js';
import { createSetupGuide, setupVerificationPassed, verifySetup } from './setup.js';

type SetupVerification = ReturnType<typeof verifySetup>;

/** Skipped health (--no-init-global) proves installation only; it must not claim health. */
function setupResult(verification: SetupVerification, passed: boolean) {
  if (!passed) return 'verification-failed' as const;
  return verification.every(({ runtimeHealth }) => runtimeHealth === 'passed')
    ? ('installed-and-healthy' as const)
    : ('installed' as const);
}

function completionMessage(verification: SetupVerification, passed: boolean, inspect: string) {
  if (!passed) return `Setup installed, but verification failed. Inspect with ${inspect}.`;
  return verification.every(({ runtimeHealth }) => runtimeHealth === 'passed')
    ? 'Setup complete. Deterministic health passed; real Host behavior is not yet verified.'
    : 'Setup installed. Deterministic health was skipped; real Host behavior is not yet verified.';
}

export async function executeSetup(
  adapters: Adapter[],
  options: CliOptions,
  context: ExecuteContext,
  interactive: boolean,
): Promise<number> {
  const guide = createSetupGuide(adapters, options);
  if (options.dryRun) {
    if (options.json || !interactive) context.io.log(JSON.stringify(guide));
    else printSetupGuide(guide, context.io);
    if (interactive)
      finishInteractive('Setup preview complete. No files were changed.', context.output);
    return 0;
  }
  if (interactive) printSetupGuide(guide, context.io);
  const conflicts = guide.adapters.flatMap((plan) =>
    plan.outputs.filter(({ state }) => ['unmanaged', 'modified'].includes(state)),
  );
  if (conflicts.length > 0 && !options.force) {
    const states = [...new Set(conflicts.map(({ state }) => state))].join(', ');
    throw new HarnessmithError(
      'SAFETY_CONFLICT',
      `Setup refused ${states} targets by default; review setup --dry-run and use explicit --force only after verifying backups and ownership`,
      3,
    );
  }
  if (!interactive && !options.yes) {
    throw new HarnessmithError(
      'CLI_USAGE',
      'Non-interactive setup requires a prior dry-run and explicit --yes confirmation',
      2,
    );
  }
  if (interactive && !(await confirmSetup({ input: context.input, output: context.output }))) {
    finishInteractive('Setup cancelled. No files were changed.', context.output);
    return 0;
  }
  let results: InstallResult[];
  try {
    results = installWithSkills(adapters, {
      env: context.env,
      ...(options.force === undefined ? {} : { force: options.force }),
      noInitGlobal: options.initGlobal === false,
    });
  } catch (error) {
    const skillFailed =
      error instanceof HarnessmithError && error.reason === 'skill-install-failed';
    throw new HarnessmithError(
      error instanceof HarnessmithError ? error.code : 'INTERNAL_ERROR',
      skillFailed
        ? `Setup is partially complete: ${error instanceof Error ? error.message : String(error)}`
        : `Setup failed during the Host transaction, which attempted rollback. Inspect setup --dry-run, status, and the restore path before retrying: ${error instanceof Error ? error.message : String(error)}`,
      error instanceof HarnessmithError ? error.exitCode : 1,
      { cause: error instanceof Error ? error : undefined },
    );
  }
  const verification = verifySetup(adapters, options, context.env);
  const passed = setupVerificationPassed(verification);
  const report = {
    ...guide,
    phase: 'complete' as const,
    result: setupResult(verification, passed),
    installation: results,
    verification,
    firstValue: firstValueFromSetupVerification(verification),
  };
  if (options.json) context.io.log(JSON.stringify(report));
  else {
    printInstallResults(results, context.io, { interactive, output: context.output });
    printSetupVerification(verification, context.io);
    const { installed, healthy, hostConfigured, hostVerified } = report.firstValue.states;
    context.io.log(
      `  First Value: installed=${installed.status}, healthy=${healthy.status}, host-configured=${hostConfigured.status}, host-verified=${hostVerified.status}`,
    );
    context.io.log(
      `  First Value next ${report.firstValue.nextAction.code}  ${report.firstValue.nextAction.command}`,
    );
    context.io.log(`First task: ${guide.minimalExample.prompt}`);
  }
  if (interactive) {
    finishInteractive(
      completionMessage(verification, passed, guide.recovery.inspect),
      context.output,
    );
  }
  return passed ? 0 : 1;
}
