export interface ProfileData {
  id: string;
  username: string;
  actionsLogged: number;
  lastActive: Date;
}

export interface ProfileMutationInput {
  username?: string;
  actionsLogged?: number;
}

export interface ProfileSchema {
  Params: { id: string };
  Body: ProfileMutationInput;
}

export interface ProfileParamsSchema {
  Params: { id: string };
}
