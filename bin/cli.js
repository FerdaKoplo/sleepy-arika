#!/usr/bin/env node

const { program } = require("commander");
const fs = require("fs-extra");
const path = require("path");
const chalk = require("chalk");
const prompts = require("prompts");

const DB_URLS = {
  mysql: "mysql://admin:password@127.0.0.1:3306/arika-db",
  postgres: "postgresql://admin:password@127.0.0.1:5432/arika-db",
  mongo: "mongodb://admin:password@127.0.0.1:27017/arika-db?authSource=admin&replicaSet=rs0",
};

const SKIP_COPY_NAMES = new Set([
  "node_modules",
  ".DS_Store",
  "package-lock.json",
  "dist",
  "build",
]);

async function scaffoldProject(projectDirectory, options) {
  let database = options.db;

  if (!database) {
    console.log(chalk.cyan(`\n*yawns* Let me grab my notebook...`));

    const response = await prompts({
      type: "select",
      name: "database",
      message: "Which database should Arika use to store her memories?",
      choices: [
        {
          title: "MySQL",
          description: "The classic relational notebook",
          value: "mysql",
        },
        {
          title: "PostgreSQL",
          description: "The heavy-duty structured notebook",
          value: "postgres",
        },
        {
          title: "MongoDB",
          description: "The flexible NoSQL notebook",
          value: "mongo",
        },
      ],
      initial: 0,
    });

    database = response.database;
  }

  if (!database || !DB_URLS[database]) {
    console.log(chalk.red(`Nevermind then, going back to sleep...`));
    process.exit(1);
  }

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

  console.log(
    chalk.gray(
      `\n[System] Waking up Arika and setting up ${database}...`,
    ),
  );

  try {
    fs.copySync(templatePath, targetPath, {
      filter: (src) => {
        const base = path.basename(src);
        return !SKIP_COPY_NAMES.has(base) && !base.endsWith(".tsbuildinfo");
      },
    });

    const dbOptionsPath = path.join(targetPath, "_db-options", database);

    const basePackagePath = path.join(targetPath, "package.json");
    const dockerFile = path.join(dbOptionsPath, "docker-compose.yml");
    const schemaFile = path.join(dbOptionsPath, "schema.prisma");
    const adapterFile = path.join(dbOptionsPath, "adapter.ts");
    const prismaConfigFile = path.join(dbOptionsPath, "prisma.config.ts");

    if (fs.existsSync(dockerFile)) {
      fs.copySync(dockerFile, path.join(targetPath, "docker-compose.yml"));
    }
    if (fs.existsSync(schemaFile)) {
      fs.copySync(schemaFile, path.join(targetPath, "schema.prisma"));
    }
    if (fs.existsSync(adapterFile)) {
      fs.copySync(
        adapterFile,
        path.join(targetPath, "compartments", "adapter.ts"),
      );
    }

    const targetPrismaConfig = path.join(targetPath, "prisma.config.ts");
    if (fs.existsSync(prismaConfigFile)) {
      fs.copySync(prismaConfigFile, targetPrismaConfig);
    } else if (database === "mongo" && fs.existsSync(targetPrismaConfig)) {
      // MongoDB uses Prisma 6 schema datasource url instead of prisma.config.ts
      fs.removeSync(targetPrismaConfig);
    }

    const depsFragmentPath = path.join(dbOptionsPath, "deps.json");
    if (fs.existsSync(depsFragmentPath)) {
      const basePackage = fs.readJsonSync(basePackagePath);
      const dbDeps = fs.readJsonSync(depsFragmentPath);

      basePackage.name = path.basename(targetPath);
      if (dbDeps.dependencies) {
        basePackage.dependencies = {
          ...basePackage.dependencies,
          ...dbDeps.dependencies,
        };
      }
      if (dbDeps.devDependencies) {
        basePackage.devDependencies = {
          ...basePackage.devDependencies,
          ...dbDeps.devDependencies,
        };
      }

      fs.writeJsonSync(basePackagePath, basePackage, { spaces: 2 });
    }

    fs.writeFileSync(
      path.join(targetPath, ".env"),
      `DATABASE_URL="${DB_URLS[database]}"\n`,
      "utf8",
    );

    fs.removeSync(path.join(targetPath, "_db-options"));

    const gitignorePath = path.join(targetPath, "gitignore");
    const properGitignorePath = path.join(targetPath, ".gitignore");
    if (fs.existsSync(gitignorePath) && !fs.existsSync(properGitignorePath)) {
      fs.renameSync(gitignorePath, properGitignorePath);
    }

    console.log(
      chalk.green(
        `Arika is awake with her ${database} notebook in /${projectDirectory}`,
      ),
    );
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
  .option("--db <database>", "Database provider (mysql, postgres, mongo)")
  .action(scaffoldProject);

program.parse(process.argv);
