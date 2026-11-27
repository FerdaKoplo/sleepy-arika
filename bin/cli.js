#!/usr/bin/env node

const { program } = require("commander");
const fs = require("fs-extra");
const path = require("path");
const chalk = require("chalk");

const MYSQL_DATABASE_URL = "mysql://admin:password@127.0.0.1:3306/arika-db";

const SKIP_COPY_NAMES = new Set([
  "node_modules",
  ".DS_Store",
  "package-lock.json",
  "dist",
  "build",
  ".arika-wal",
]);

function scaffoldProject(projectDirectory) {
  const targetPath = path.resolve(process.cwd(), projectDirectory);
  const templatePath = path.join(__dirname, "../template");

  if (fs.existsSync(targetPath) && fs.readdirSync(targetPath).length > 0) {
    console.error(
      chalk.red(
        `\nDirectory "${projectDirectory}" already exists and is not empty.`,
      ),
    );
    process.exit(1);
  }

  console.log(chalk.cyan(`\n*yawns* Let me grab my notebook...`));
  console.log(
    chalk.gray(`\n[System] Waking up Arika in ${projectDirectory}...`),
  );

  try {
    fs.copySync(templatePath, targetPath, {
      filter: (src) => {
        const base = path.basename(src);
        return !SKIP_COPY_NAMES.has(base) && !base.endsWith(".tsbuildinfo");
      },
    });

    const basePackagePath = path.join(targetPath, "package.json");
    if (fs.existsSync(basePackagePath)) {
      const basePackage = fs.readJsonSync(basePackagePath);
      basePackage.name = path.basename(targetPath);
      fs.writeJsonSync(basePackagePath, basePackage, { spaces: 2 });
    }

    fs.writeFileSync(
      path.join(targetPath, ".env"),
      `DATABASE_URL="${MYSQL_DATABASE_URL}"\n`,
      "utf8",
    );

    const gitignorePath = path.join(targetPath, "gitignore");
    const properGitignorePath = path.join(targetPath, ".gitignore");
    if (fs.existsSync(gitignorePath) && !fs.existsSync(properGitignorePath)) {
      fs.renameSync(gitignorePath, properGitignorePath);
    }

    console.log(chalk.green(`Arika is awake in /${projectDirectory}`));
    console.log(chalk.white(`\nHere is how to get started:`));
    console.log(chalk.cyan(`  cd ${projectDirectory}`));
    console.log(chalk.cyan(`  npm install`));
    console.log(chalk.cyan(`  docker compose up -d`));
    console.log(chalk.cyan(`  npx prisma generate && npx prisma db push`));
    console.log(chalk.cyan(`  npm run dev\n`));
  } catch (err) {
    console.error(chalk.red(`\nArika tripped and dropped the files:`), err);
    process.exit(1);
  }
}

program
  .name("call-arika")
  .description(
    "Wake up a high-performance write-behind cache backend boilerplate",
  )
  .argument("<project-directory>", "Directory to wake Arika up in")
  .action(scaffoldProject);

program.parse(process.argv);
