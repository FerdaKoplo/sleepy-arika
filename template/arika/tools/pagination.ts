import type { PaginationParams, PrismaDelegate } from "../pockets/type";
import type { FastifyRequest } from "fastify";

export async function skimNotebook<TModel, TWhereInput, TOrderByInput>(
  request: FastifyRequest<{ Querystring: PaginationParams }>,
  model: PrismaDelegate<TModel, TWhereInput, TOrderByInput>,
  config: {
    searchField?: keyof TWhereInput;
    defaultLimit?: number;
    maxLimit?: number;
    defaultOrderBy?: TOrderByInput;
    /** Set true on PostgreSQL/MongoDB; leave false for MySQL (where `mode: "insensitive"` throws). */
    caseInsensitive?: boolean;
  },
) {
  const rawPage = Number(request.query.page);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;

  const fallbackLimit = config.defaultLimit ?? 10;
  const maxLimit = config.maxLimit ?? 100;
  const rawLimit = Number(request.query.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, Math.floor(rawLimit))
      : Math.min(maxLimit, fallbackLimit);

  const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
  const skip = (page - 1) * limit;

  const whereClause: Record<string, unknown> = {};
  if (search && config.searchField) {
    whereClause[String(config.searchField)] = config.caseInsensitive
      ? { contains: search, mode: "insensitive" }
      : { contains: search };
  }

  const [total, data] = await Promise.all([
    model.count({ where: whereClause as TWhereInput }),
    model.findMany({
      where: whereClause as TWhereInput,
      skip,
      take: limit,
      orderBy: config.defaultOrderBy,
    }),
  ]);

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
    data,
  };
}
