import { TRPCError } from "@trpc/server";

export const notFound = (what = "page") =>
  new TRPCError({ code: "NOT_FOUND", message: `This ${what} does not exist, or you do not have access to it.` });
export const forbidden = (message = "You do not have permission to do that.") => new TRPCError({ code: "FORBIDDEN", message });
export const badRequest = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
export const conflict = (message: string) => new TRPCError({ code: "CONFLICT", message });
