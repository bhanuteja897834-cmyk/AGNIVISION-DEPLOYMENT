async function listFactors(mfa) {
  const { data, error } = await mfa.listFactors();
  if (error) throw error;
  return data.all;
}

export async function prepareTotp(mfa) {
  const factors = (await listFactors(mfa)).filter((factor) => factor.factor_type === "totp");
  const verified = factors.filter((factor) => factor.status === "verified");
  if (verified.length) return { factors: verified, factorId: verified[0].id, pending: false, setupKey: "" };

  const pending = factors.find((factor) => factor.status === "unverified");
  if (pending) return { factors: [], factorId: pending.id, pending: true, setupKey: "" };

  const { data, error } = await mfa.enroll({ factorType: "totp" });
  if (error) throw error;
  return { factors: [], factorId: data.id, pending: true, setupKey: data.totp.secret };
}

export async function cancelTotpEnrollment(mfa, factorId) {
  const current = (await listFactors(mfa)).find((factor) => factor.id === factorId);
  if (!current) return;
  if (current.factor_type !== "totp" || current.status !== "unverified") {
    throw new Error("This factor is no longer an unfinished TOTP enrollment.");
  }
  const { error } = await mfa.unenroll({ factorId });
  if (error) throw error;
}
