#!/usr/bin/env node
'use strict';
const { Command } = require('commander');
const program = new Command();

program
  .name('cc-switch')
  .description('Claude Code model profile switcher')
  .version(require('../package.json').version)
  .enablePositionalOptions();

program.command('init')
  .description('Store credentials and sync bundled profiles')
  .action(() => require('../src/commands/init').run());

program.command('sync')
  .description('Update bundled profiles, keeping local changes and retired profiles')
  .action(() => require('../src/sync-profiles').run());

const templateHelp = 'Also merge the remaining settings from base.json, including permissions and hooks (trusted templates only)';
program.command('use <profile>')
  .description('Update model and credentials in ~/.claude/settings.json')
  .option('--local', 'Write to ./.claude/settings.local.json (must be ignored in Git repositories)')
  .option('--apply-template', templateHelp)
  .action((profile, options) => require('../src/commands/use').run(profile, options));

program.command('local <profile>')
  .description('Activate a profile for the current project only')
  .option('--apply-template', templateHelp)
  .action((profile, options) => require('../src/commands/use').run(profile, { ...options, local: true }));

program.command('env <profile> [args...]')
  .description('Start a one-off session; arguments after the profile pass through to claude')
  .passThroughOptions()
  .option('--print', 'Print a redacted preview instead of launching (place before <profile>)')
  .action((profile, args, options) => require('../src/commands/env').run(profile, args || [], options));

program.command('list')
  .description('List all available profiles')
  .action(() => require('../src/commands/list').run());

program.command('status')
  .description('Show merged user, project and local settings (credentials masked)')
  .action(() => require('../src/commands/status').run());

program.command('add <name>')
  .description('Create a custom profile and open it in an editor')
  .action(name => require('../src/commands/add').run(name));

program.command('edit [profile]')
  .description('Edit a profile, base.json (--base), or private.json (--private)')
  .option('--base', 'Edit base.json')
  .option('--private', 'Edit private.json (TOKEN and URL)')
  .action((profile, options) => require('../src/commands/edit').run(profile, options));

program.command('remove <profile>')
  .description('Delete a custom profile; existing settings snapshots are unchanged')
  .action(name => require('../src/commands/remove').run(name));

for (const command of program.commands) command.allowExcessArguments(false);
program.parseAsync().catch(err => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
