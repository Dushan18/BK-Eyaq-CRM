// What the API shows of a customer's profile photo: Meta's signed URL and when it stops
// working. `profilePhoto` is null for WhatsApp, for customers never looked up, and while
// photos are off; `url` is null when there is no usable photo (none, no permission, or
// expired). The token, the status and the sync bookkeeping never leave the backend.
export const profilePhotoSelect = {
  select: { url: true, expiresAt: true },
} as const;
