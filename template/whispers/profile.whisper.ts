import { PaginationParams } from "@arika/pockets/type";
import { skimNotebook } from "@arika/tools/pagination";
import { defineWhisper } from "@arika/tools/router";
import { prisma } from "compartments/adapter";
import { ProfileParamsSchema, ProfileSchema } from "compartments/interfaces";
import { ProfileWake } from "wakes/profile.wake";

export const clusteredProfileWhisper = defineWhisper<ProfileSchema>({
  method: "POST",
  url: "/api/clustered/profile/:id",
  options: {
    schema: {
      params: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string", minLength: 1 },
        },
      },
      body: {
        type: "object",
        properties: {
          username: { type: "string", minLength: 1 },
          actionsLogged: { type: "integer", minimum: 0 },
        },
      },
    },
  },
  handler: async (request) => {
    const userId = request.params.id;
    const { username, actionsLogged } = request.body ?? {};

    const updatedProfile = await ProfileWake.recordActivity(userId, {
      username,
      actionsLogged,
    });

    return {
      message: "Memory cluster updated instantly",
      data: updatedProfile,
    };
  },
});

export const getProfileWhisper = defineWhisper<ProfileParamsSchema>({
  method: "GET",
  url: "/api/clustered/profile/:id",
  options: {
    schema: {
      params: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string", minLength: 1 },
        },
      },
    },
  },
  handler: async (request, reply) => {
    const profile = await ProfileWake.getProfile(request.params.id);
    if (!profile) {
      return reply.code(404).send({ message: "Profile not found" });
    }
    return { data: profile };
  },
});

export const deleteProfileWhisper = defineWhisper<ProfileParamsSchema>({
  method: "DELETE",
  url: "/api/clustered/profile/:id",
  options: {
    schema: {
      params: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string", minLength: 1 },
        },
      },
    },
  },
  handler: async (request) => {
    const existedInCache = await ProfileWake.deleteProfile(request.params.id);
    return {
      message: "Profile marked for deletion in memory cluster",
      existedInCache,
    };
  },
});

export const searchProfileWhisper = defineWhisper<{
  Querystring: PaginationParams;
}>({
  method: "GET",
  url: "/api/profiles",
  handler: async (request) => {
    return skimNotebook(request, prisma.profile, {
      searchField: "username",
      defaultLimit: 5,
    });
  },
});
