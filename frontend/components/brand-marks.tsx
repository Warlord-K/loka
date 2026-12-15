import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  size?: number | string;
  className?: string;
  weight?: string;
  monochrome?: boolean;
}

export function GitHubMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

export function AppleMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}

export function SlackMark({ size = 16, className, monochrome = false }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 54 54" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <g fill="none" fillRule="evenodd">
        <path
          d="M19.712.133a5.381 5.381 0 0 0-5.376 5.387 5.381 5.381 0 0 0 5.376 5.386h5.376V5.52A5.381 5.381 0 0 0 19.712.133m0 14.365H5.376A5.381 5.381 0 0 0 0 19.884a5.381 5.381 0 0 0 5.376 5.387h14.336a5.381 5.381 0 0 0 5.376-5.387 5.381 5.381 0 0 0-5.376-5.386"
          fill={monochrome ? "currentColor" : "#36C5F0"}
        />
        <path
          d="M53.76 19.884a5.381 5.381 0 0 0-5.376-5.386 5.381 5.381 0 0 0-5.376 5.386v5.387h5.376a5.381 5.381 0 0 0 5.376-5.387m-14.336 0V5.52A5.381 5.381 0 0 0 34.048.133a5.381 5.381 0 0 0-5.376 5.387v14.364a5.381 5.381 0 0 0 5.376 5.387 5.381 5.381 0 0 0 5.376-5.387"
          fill={monochrome ? "currentColor" : "#2EB67D"}
        />
        <path
          d="M34.048 54a5.381 5.381 0 0 0 5.376-5.387 5.381 5.381 0 0 0-5.376-5.386h-5.376v5.386A5.381 5.381 0 0 0 34.048 54m0-14.365h14.336a5.381 5.381 0 0 0 5.376-5.386 5.381 5.381 0 0 0-5.376-5.387H34.048a5.381 5.381 0 0 0-5.376 5.387 5.381 5.381 0 0 0 5.376 5.386"
          fill={monochrome ? "currentColor" : "#ECB22E"}
        />
        <path
          d="M0 34.249a5.381 5.381 0 0 0 5.376 5.386 5.381 5.381 0 0 0 5.376-5.386v-5.387H5.376A5.381 5.381 0 0 0 0 34.25m14.336-.001v14.364A5.381 5.381 0 0 0 19.712 54a5.381 5.381 0 0 0 5.376-5.387V34.25a5.381 5.381 0 0 0-5.376-5.387 5.381 5.381 0 0 0-5.376 5.387"
          fill={monochrome ? "currentColor" : "#E01E5A"}
        />
      </g>
    </svg>
  );
}

export function GoogleMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.7-6.1 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 16 19 13 24 13c3.1 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.2-7.9l-6.5 5C9.6 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.2 5.6l6.2 5.2c-.4.4 6.7-4.9 6.7-14.8 0-1.2-.1-2.3-.4-3.5z" />
    </svg>
  );
}

export function GoogleCalendarMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M17.5 6.5h-11v11h11v-11z" fill="#fff" />
      <path d="M17.5 17.5l4-4v-7a2 2 0 0 0-2-2h-2v13z" fill="#FBBC04" />
      <path d="M6.5 17.5v4h11l4-4h-15z" fill="#34A853" />
      <path d="M2.5 6.5v11h4v-11h-4z" fill="#4285F4" />
      <path d="M4.5 2.5a2 2 0 0 0-2 2v2h4v-4h-2z" fill="#1967D2" />
      <path d="M6.5 2.5v4h11v-4h-11z" fill="#4285F4" />
      <path d="M17.5 2.5v4h4v-2a2 2 0 0 0-2-2h-2z" fill="#1967D2" />
      <path d="M2.5 17.5v2a2 2 0 0 0 2 2h2v-4h-4z" fill="#1967D2" />
      <path d="M17.5 17.5v4l4-4h-4z" fill="#EA4335" />
      <path d="M10.1 14.9c-.5 0-.9-.1-1.3-.4-.3-.2-.6-.6-.7-1l.9-.4c.1.3.2.5.4.6.2.2.4.2.7.2s.5-.1.7-.2c.2-.2.3-.4.3-.6 0-.3-.1-.5-.3-.6-.2-.2-.5-.2-.8-.2h-.5v-.9h.5c.3 0 .5-.1.7-.2.2-.1.3-.3.3-.5s-.1-.4-.2-.5c-.2-.1-.4-.2-.6-.2s-.4.1-.6.2c-.2.1-.3.3-.3.5l-.9-.4c.1-.4.4-.7.7-.9.3-.2.7-.3 1.1-.3.4 0 .7.1 1 .2.3.1.5.3.7.6.2.2.2.5.2.8 0 .3-.1.6-.2.8-.2.2-.4.4-.6.5v.1c.3.1.6.3.8.6.2.3.3.6.3 1 0 .4-.1.7-.3 1-.2.3-.4.5-.8.7-.3.1-.7.2-1.1.2zm4.3-.1V10l-1 .7-.5-.8 1.8-1.3h.7v6.2h-1z" fill="#4285F4" />
    </svg>
  );
}

export function GmailMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M3.5 19.5h3.2v-7.8L2 8.2v9.8c0 .8.7 1.5 1.5 1.5z" fill="#4285F4" />
      <path d="M17.3 19.5h3.2c.8 0 1.5-.7 1.5-1.5V8.2l-4.7 3.5v7.8z" fill="#34A853" />
      <path d="M17.3 6.2v5.5L22 8.2V6.4c0-1.9-2.1-2.9-3.6-1.8l-1.1 1.6z" fill="#FBBC04" />
      <path d="M6.7 11.7V6.2L12 10.2l5.3-4v5.5L12 15.7l-5.3-4z" fill="#EA4335" />
      <path d="M2 6.4v1.8l4.7 3.5V6.2L5.6 4.6C4.1 3.5 2 4.5 2 6.4z" fill="#C5221F" />
    </svg>
  );
}

export function LinearMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path
        fill="#5E6AD2"
        d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857L39.3342 97.1782c.6889.6889.0915 1.8189-.857 1.5964C20.0515 94.4522 5.54779 79.9485 1.22541 61.5228ZM.00189135 46.8891c-.01764375.2833.08887215.5599.28957165.7606L52.3503 99.7085c.2007.2007.4773.3075.7606.2896 2.3692-.1476 4.6938-.46 6.9624-.9259.7645-.157 1.0301-1.0963.4782-1.6481L2.57595 39.4485c-.55186-.5519-1.49117-.2863-1.648174.4782-.465915 2.2686-.77832 4.5932-.92588465 6.9624ZM4.21093 29.7054c-.16649.3738-.08169.8106.20765 1.1l64.77602 64.776c.2894.2894.7262.3742 1.1.2077 1.7861-.7956 3.5171-1.6927 5.1855-2.684.5521-.328.6373-1.0867.1832-1.5407L8.43566 24.3367c-.45409-.4541-1.21271-.3689-1.54074.1832-.99132 1.6684-1.88843 3.3994-2.68399 5.1855ZM12.6587 18.074c-.3701-.3701-.393-.9637-.0443-1.3541C21.7795 6.45931 35.1114 0 49.9519 0 77.5927 0 100 22.4073 100 50.0481c0 14.8405-6.4593 28.1724-16.7199 37.3375-.3903.3487-.984.3258-1.3542-.0443L12.6587 18.074Z"
      />
    </svg>
  );
}

export function NotionMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M6.017 4.313l55.333-4.087c6.797-.583 8.543-.19 12.817 2.917l17.663 12.443c2.913 2.14 3.883 2.723 3.883 5.053v68.243c0 4.277-1.553 6.807-6.99 7.193L24.467 99.967c-4.08.193-6.023-.39-8.16-3.113L3.3 79.94c-2.333-3.113-3.3-5.443-3.3-8.167V11.113c0-3.497 1.553-6.413 6.017-6.8z" fill="#fff" />
      <path fillRule="evenodd" clipRule="evenodd" d="M61.35.227l-55.333 4.087C1.553 4.7 0 7.617 0 11.113v60.66c0 2.723.967 5.053 3.3 8.167l13.007 16.913c2.137 2.723 4.08 3.307 8.16 3.113l64.257-3.89c5.433-.387 6.99-2.917 6.99-7.193V20.64c0-2.21-.873-2.847-3.443-4.733L74.167 3.143c-4.273-3.107-6.02-3.5-12.817-2.917zM25.92 19.523c-5.247.353-6.437.433-9.417-1.99L8.927 11.507c-.77-.78-.383-1.753 1.557-1.947l53.193-3.887c4.467-.39 6.793 1.167 8.54 2.527l9.123 6.61c.39.197 1.36 1.36.193 1.36l-54.933 3.307-.68.047zM19.803 88.3V30.367c0-2.53.777-3.697 3.103-3.893L86 22.78c2.14-.193 3.107 1.167 3.107 3.693v57.547c0 2.53-.39 4.67-3.883 4.863l-60.377 3.5c-3.493.193-5.043-.97-5.043-4.083zm59.6-54.827c.387 1.75 0 3.5-1.75 3.7l-2.91.577v42.773c-2.527 1.36-4.853 2.137-6.797 2.137-3.107 0-3.883-.973-6.21-3.887l-19.03-29.94v28.967l6.02 1.363s0 3.5-4.857 3.5l-13.39.777c-.39-.78 0-2.723 1.357-3.11l3.497-.97v-38.3L30.48 40.667c-.39-1.75.58-4.277 3.3-4.473l14.367-.967 19.8 30.327v-26.83l-5.047-.58c-.39-2.143 1.163-3.7 3.103-3.89l13.4-.78z" fill="#191919" />
    </svg>
  );
}

export function YouTubeMark({ size = 14, className }: BrandMarkProps) {
  const num = typeof size === "number" ? size : 14;
  return (
    <svg viewBox="0 0 28 20" width={Math.round(num * 1.4)} height={num} aria-hidden className={cn("shrink-0", className)}>
      <path fill="#FF0000" d="M27.4 3.1A3.5 3.5 0 0 0 25 .6C22.8 0 14 0 14 0S5.2 0 3 .6A3.5 3.5 0 0 0 .6 3.1C0 5.3 0 10 0 10s0 4.7.6 6.9A3.5 3.5 0 0 0 3 19.4C5.2 20 14 20 14 20s8.8 0 11-.6a3.5 3.5 0 0 0 2.4-2.5c.6-2.2.6-6.9.6-6.9s0-4.7-.6-6.9Z" />
      <path fill="#FFFFFF" d="M11.2 14.3 18.5 10l-7.3-4.3v8.6Z" />
    </svg>
  );
}

export function XMark({ size = 14, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function GoogleDriveMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M8.5 3.5h7l6.5 11.2-3.5 6.1L12 9.6 8.5 3.5z" fill="#FFBA00" />
      <path d="M2 14.7 8.5 3.5 12 9.6 5.5 20.8 2 14.7z" fill="#00AC47" />
      <path d="M5.5 20.8 9 14.7h13l-3.5 6.1h-13z" fill="#2684FC" />
      <path d="M5.5 20.8 9 14.7H2l3.5 6.1z" fill="#0066DA" />
      <path d="M18.5 20.8 22 14.7h-6.5l3 6.1z" fill="#EA4335" />
    </svg>
  );
}

export function GoogleDocsMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="#4285F4" />
      <path d="M14.5 2 20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2z" fill="#A1C2FA" />
      <path d="M7.5 11.5h9v1.5h-9v-1.5zm0 3h9V16h-9v-1.5zm0 3h6V19h-6v-1.5z" fill="#fff" />
    </svg>
  );
}

export function GoogleSheetsMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="#0F9D58" />
      <path d="M14.5 2 20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2z" fill="#87CEAC" />
      <path d="M7.5 11.2h9v7.3h-9v-7.3zm1.4 1.4v1.6h2.6v-1.6H8.9zm3.8 0v1.6h2.4v-1.6h-2.4zm-3.8 2.8v1.7h2.6v-1.7H8.9zm3.8 0v1.7h2.4v-1.7h-2.4z" fill="#fff" />
    </svg>
  );
}

export function GoogleSlidesMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="#F4B400" />
      <path d="M14.5 2 20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2z" fill="#FBE08C" />
      <path d="M7.5 11.5h9v6.5h-9v-6.5zm1.5 1.5v3.5h6V13H9z" fill="#fff" />
    </svg>
  );
}

export function GoogleFormsMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="#7248B9" />
      <path d="M14.5 2 20 7.5h-4a1.5 1.5 0 0 1-1.5-1.5V2z" fill="#C4B0E6" />
      <circle cx="8.3" cy="12.2" r="0.9" fill="#fff" />
      <circle cx="8.3" cy="15.2" r="0.9" fill="#fff" />
      <circle cx="8.3" cy="18.2" r="0.9" fill="#fff" />
      <path d="M10.4 11.5h6.1V13h-6.1v-1.5zm0 3h6.1V16h-6.1v-1.5zm0 3h6.1V19h-6.1v-1.5z" fill="#fff" />
    </svg>
  );
}

export function DiscordMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="#5865F2" aria-hidden className={cn("shrink-0", className)}>
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export function GoogleMeetMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M14.5 11.5v-4.2c0-.9-.7-1.6-1.6-1.6H7.2v5.8h7.3z" fill="#00832D" />
      <path d="M7.2 5.7H4.1c-.9 0-1.6.7-1.6 1.6v4.2h4.7V5.7z" fill="#0066DA" />
      <path d="M7.2 11.5H2.5v5.2c0 .9.7 1.6 1.6 1.6h3.1v-6.8z" fill="#EA4335" />
      <path d="M14.5 11.5H7.2v6.8h5.7c.9 0 1.6-.7 1.6-1.6v-5.2z" fill="#FFBA00" />
      <path d="M14.5 11.5l5.1-4.3c.7-.6 1.9-.1 1.9.9v7.8c0 1-1.2 1.5-1.9.9l-5.1-4.3v-1z" fill="#00AC47" />
      <path d="M14.5 11.5v1l5.1 4.3c.7.6 1.9.1 1.9-.9V12h-7v-.5z" fill="#00832D" />
    </svg>
  );
}

export function ZoomMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <rect width="24" height="24" rx="5.5" fill="#0B5CFF" />
      <path d="M4.8 9.2c0-1 .8-1.7 1.8-1.7h6.6c1 0 1.8.8 1.8 1.7v5.6c0 1-.8 1.7-1.8 1.7H6.6c-1 0-1.8-.8-1.8-1.7V9.2zm11.2 1.3l3.1-2.2c.4-.3 1 0 1 .5v6.4c0 .5-.6.8-1 .5L16 13.5v-3z" fill="#fff" />
    </svg>
  );
}

export function TeamsMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <circle cx="17.8" cy="7.2" r="2.1" fill="#5059C9" />
      <path d="M15.8 10.3h4.5c.7 0 1.2.5 1.2 1.2v4.3a2.7 2.7 0 0 1-2.7 2.7h-.5a2.5 2.5 0 0 1-2.5-2.5v-5.7z" fill="#5059C9" />
      <circle cx="11.5" cy="6.4" r="2.7" fill="#7B83EB" />
      <path d="M7.2 10.3h8.4c.8 0 1.4.6 1.4 1.4v4.7a4.2 4.2 0 0 1-4.2 4.2h-1.4a4.2 4.2 0 0 1-4.2-4.2v-6.1z" fill="#7B83EB" />
      <rect x="2.5" y="7.8" width="9.2" height="9.2" rx="1.6" fill="#4B53BC" />
      <path d="M5.1 10.3h4v1.1H7.7v3.4H6.5v-3.4H5.1v-1.1z" fill="#fff" />
    </svg>
  );
}

export function FigmaMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M8.5 22a3.5 3.5 0 0 0 3.5-3.5V15H8.5a3.5 3.5 0 0 0 0 7z" fill="#0ACF83" />
      <path d="M5 11.5A3.5 3.5 0 0 1 8.5 8H12v7H8.5A3.5 3.5 0 0 1 5 11.5z" fill="#A259FF" />
      <path d="M5 4.5A3.5 3.5 0 0 1 8.5 1H12v7H8.5A3.5 3.5 0 0 1 5 4.5z" fill="#F24E1E" />
      <path d="M12 1h3.5a3.5 3.5 0 1 1 0 7H12V1z" fill="#FF7262" />
      <path d="M19 11.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z" fill="#1ABCFE" />
    </svg>
  );
}

export function LoomMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <g stroke="#625DF5" strokeWidth="2.4" strokeLinecap="round">
        <line x1="12" y1="3" x2="12" y2="21" />
        <line x1="3" y1="12" x2="21" y2="12" />
        <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
        <line x1="18.4" y1="5.6" x2="5.6" y2="18.4" />
      </g>
      <circle cx="12" cy="12" r="3.4" fill="#fff" stroke="#625DF5" strokeWidth="2" />
    </svg>
  );
}

export function SentryMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="#6C5FC7" aria-hidden className={cn("shrink-0", className)}>
      <path d="M13.91 2.97a2.19 2.19 0 0 0-3.82 0L7.55 7.38c4.62 2.67 7.67 7.45 7.9 12.83h-2.29c-.22-4.14-2.5-7.82-6.06-9.84l-1.57 2.71a8.5 8.5 0 0 1 4.46 7.13H5.5a.9.9 0 0 1-.78-1.35l1.2-2.08a6.2 6.2 0 0 0-1.94-1.12l-1.2 2.08A3.18 3.18 0 0 0 5.5 22.5h13a3.18 3.18 0 0 0 2.76-4.76L13.91 2.97zm-2.85 1.13a.9.9 0 0 1 1.56 0l7.35 12.73a.9.9 0 0 1-.78 1.35h-1.46c-.25-6.15-3.7-11.63-8.95-14.69l2.28-3.95z" />
    </svg>
  );
}

export function VercelMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M12 2.5 23 21.5H1L12 2.5z" />
    </svg>
  );
}

export function PostgresMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M17.3 3.2c-1.4-.4-2.9-.1-4.1.6-.8-.3-1.7-.4-2.6-.3-1.3.1-2.5.6-3.5 1.4-2.1 1.8-2.8 4.9-1.7 7.5.6 1.4 1.6 2.6 2.8 3.4.3.2.5.6.5 1v3.1c0 .9.7 1.6 1.6 1.6h.8c.8 0 1.4-.6 1.5-1.3l.3-2.5c.6.1 1.3.1 1.9-.1l.4 1.8c.2.9 1.1 1.5 2 1.3.8-.2 1.4-1 1.3-1.8l-.2-2.6c1.5-1.3 2.5-3.2 2.7-5.3.2-3.4-1.2-7-3.7-7.8z" fill="#336791" />
      <circle cx="9.6" cy="8.7" r="1.1" fill="#fff" />
      <path d="M15.6 7.5c1.4.4 2.3 1.8 2.1 3.4-.2 1.3-1.1 2.3-2.3 2.6" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M12.3 12.8c.2 1.8-.3 3.5-1.4 4.8" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function PlaywrightMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M10.4 4.2C6.8 3.3 3.1 4.8 2.1 7.7c-1 2.9-.2 6.8 2.1 9.5 1.6 1.8 3.8 2.5 5.4 1.9.8-.3 1.4-.9 1.9-1.7l-.9-13.2z" fill="#E2574C" />
      <path d="M5.2 9.4a1.1 1.1 0 1 1 2.1.5 1.1 1.1 0 0 1-2.1-.5zm3.7.8a1.1 1.1 0 1 1 2.1.5 1.1 1.1 0 0 1-2.1-.5zm-3.5 3.1c1 .9 2.7 1.3 4.1.7-.4 1.2-1.8 1.9-3.1 1.4-1-.4-1.3-1.3-1-2.1z" fill="#fff" />
      <path d="M12.4 5.3c3.9-.9 7.8.7 9 3.9 1.1 3.2.2 7.5-2.4 10.4-1.8 2-4.2 2.7-6 2-1.7-.7-3.3-2.6-3.9-5.4-.7-3.3-.2-8.2 3.3-10.9z" fill="#2EAD33" />
      <path d="M13 11.4a1.2 1.2 0 1 1 2.3-.5 1.2 1.2 0 0 1-2.3.5zm4.4-.9a1.2 1.2 0 1 1 2.3-.5 1.2 1.2 0 0 1-2.3.5zm-4.1 3.7c1.4 1.1 3.6 1 5.1-.4-.2 1.8-1.6 3.1-3.3 3-1.4-.1-2.3-1.2-1.8-2.6z" fill="#fff" />
    </svg>
  );
}

export function GitLabMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M12 21.4 16 9.3H8l4 12.1z" fill="#E24329" />
      <path d="M12 21.4 8 9.3H2.4L12 21.4z" fill="#FC6D26" />
      <path d="M2.4 9.3 1.2 13a.8.8 0 0 0 .3.9L12 21.4 2.4 9.3z" fill="#FCA326" />
      <path d="M2.4 9.3H8L5.6 2a.4.4 0 0 0-.8 0L2.4 9.3z" fill="#E24329" />
      <path d="M12 21.4 16 9.3h5.6L12 21.4z" fill="#FC6D26" />
      <path d="M21.6 9.3 22.8 13a.8.8 0 0 1-.3.9L12 21.4l9.6-12.1z" fill="#FCA326" />
      <path d="M21.6 9.3H16L18.4 2a.4.4 0 0 1 .8 0l2.4 7.3z" fill="#E24329" />
    </svg>
  );
}

export function GrafanaMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <path d="M20.4 10.6c-.1-.8-.4-1.5-.9-2.2.3-.7.2-1.5-.1-2.2-.5-.8-1.4-1.1-2.2-1-.6-.8-1.4-1.4-2.4-1.6-.7-.8-1.8-1.2-2.9-1-1 .2-1.9.8-2.4 1.6-1 .1-1.9.6-2.5 1.4-.9 0-1.8.4-2.3 1.2-.5.8-.5 1.8-.2 2.7-.6.8-.9 1.8-.8 2.8.1 1 .6 1.9 1.3 2.5-.1 1 .2 2 .9 2.7.7.7 1.7 1.1 2.7 1 .8.8 1.8 1.3 3 1.3 1.1 0 2.1-.4 2.9-1.1 1 .2 2 0 2.8-.7.8-.6 1.2-1.5 1.3-2.5.9-.5 1.5-1.4 1.7-2.4.2-.9.1-1.8-.2-2.5zm-3.2 2.9c-.4 2.1-2.3 3.6-4.5 3.6-2.5 0-4.6-2-4.6-4.5 0-2 1.3-3.7 3.2-4.3 1.6-.5 3.3.1 4.2 1.4.6.9.8 2 .4 3-.4 1.1-1.4 1.8-2.5 1.8-1.1 0-1.9-.8-1.9-1.8 0-.7.5-1.3 1.2-1.4.4-.1.9.1 1.1.5.2.3.1.8-.2 1-.2.1-.5.1-.6-.1-.2-.2-.6-.1-.7.2-.1.4.2.9.6 1 .7.2 1.4-.3 1.5-1 .2-1-.5-2-1.5-2.2-1.4-.3-2.7.6-3 2-.3 1.7.8 3.3 2.5 3.6 1.8.3 3.6-.8 4.1-2.6.2-.8.9-.6.7.8z" fill="#F46800" />
    </svg>
  );
}

export function AnthropicMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M13.83 4h3.28L23 20h-3.32l-1.18-3.34h-5.16L12.16 20H8.88L13.83 4zm.74 9.7h3.26l-1.63-4.65-1.63 4.65zM6.89 4H10.2L4.32 20H1L6.89 4z" />
    </svg>
  );
}

export function ClaudeMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="#D97757" aria-hidden className={cn("shrink-0", className)}>
      <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" />
    </svg>
  );
}

export function OpenAIMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path fillRule="evenodd" clipRule="evenodd" d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>
  );
}

export function CursorMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23" />
    </svg>
  );
}

export function GeminiMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={cn("shrink-0", className)}>
      <defs>
        <linearGradient id="loka-gemini-mark" x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1C7DF7" />
          <stop offset="55%" stopColor="#8B6DF0" />
          <stop offset="100%" stopColor="#D96570" />
        </linearGradient>
      </defs>
      <path fill="url(#loka-gemini-mark)" d="M12 1.5c.7 5.7 4.8 9.8 10.5 10.5-5.7.7-9.8 4.8-10.5 10.5-.7-5.7-4.8-9.8-10.5-10.5C7.2 11.3 11.3 7.2 12 1.5z" />
    </svg>
  );
}

export function OpenRouterMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn("shrink-0", className)}>
      <path d="M3 12h4.2c1.6 0 2.5-.8 3.6-2.5L13 6.5c.6-.9 1.4-1.5 2.6-1.5H20" />
      <path d="M17.2 2.5 20 5l-2.8 2.5" />
      <path d="M3 12h4.2c1.6 0 2.5.8 3.6 2.5l2.2 3c.6.9 1.4 1.5 2.6 1.5H20" />
      <path d="M17.2 16.5 20 19l-2.8 2.5" />
    </svg>
  );
}

export function FalMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path fillRule="evenodd" clipRule="evenodd" d="M15.4 2.5H5.2A2.7 2.7 0 0 0 2.5 5.2v13.6a2.7 2.7 0 0 0 2.7 2.7h13.6a2.7 2.7 0 0 0 2.7-2.7V8.6a6.1 6.1 0 0 1-6.1-6.1zM12 16.4a4.4 4.4 0 1 0 0-8.8 4.4 4.4 0 0 0 0 8.8z" />
    </svg>
  );
}

export function XAiMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <path d="M3.4 9.5 9 17.5h3.2L6.6 9.5H3.4zm7.4 8L20.6 3.5h-3.2L7.6 17.5h3.2zM3.4 20.5h3.2l2.1-3H5.5l-2.1 3zm14-8.8v8.8h3.2V7.2l-3.2 4.5z" />
    </svg>
  );
}

export function WisprMark({ size = 16, className }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={cn("shrink-0", className)}>
      <rect x="2.5" y="9" width="2.4" height="6" rx="1.2" />
      <rect x="6.7" y="5.5" width="2.4" height="13" rx="1.2" />
      <rect x="10.8" y="3" width="2.4" height="18" rx="1.2" />
      <rect x="14.9" y="6.5" width="2.4" height="11" rx="1.2" />
      <rect x="19.1" y="9.5" width="2.4" height="5" rx="1.2" />
    </svg>
  );
}

export function IntegrationMark({
  id,
  size = 16,
  className,
}: {
  id: string;
  size?: number;
  className?: string;
}) {
  const key = id.trim().toLowerCase().replace(/_/g, "-");
  switch (key) {
    case "google-calendar":
    case "calendar":
    case "gcal":
      return <GoogleCalendarMark size={size} className={className} />;
    case "gmail":
    case "google-mail":
    case "mail":
      return <GmailMark size={size} className={className} />;
    case "google":
      return <GoogleMark size={size} className={className} />;
    case "google-meet":
    case "meet":
      return <GoogleMeetMark size={size} className={className} />;
    case "google-drive":
    case "drive":
      return <GoogleDriveMark size={size} className={className} />;
    case "google-docs":
    case "docs":
      return <GoogleDocsMark size={size} className={className} />;
    case "google-sheets":
    case "sheets":
      return <GoogleSheetsMark size={size} className={className} />;
    case "google-slides":
    case "slides":
      return <GoogleSlidesMark size={size} className={className} />;
    case "google-forms":
    case "forms":
      return <GoogleFormsMark size={size} className={className} />;
    case "discord":
      return <DiscordMark size={size} className={className} />;
    case "linear":
      return <LinearMark size={size} className={className} />;
    case "notion":
      return <NotionMark size={size} className={className} />;
    case "slack":
      return <SlackMark size={size} className={className} />;
    case "github":
      return <GitHubMark size={size} className={className} />;
    case "gitlab":
      return <GitLabMark size={size} className={className} />;
    case "figma":
      return <FigmaMark size={size} className={className} />;
    case "sentry":
      return <SentryMark size={size} className={className} />;
    case "vercel":
      return <VercelMark size={size} className={className} />;
    case "postgres":
    case "postgresql":
      return <PostgresMark size={size} className={className} />;
    case "playwright":
      return <PlaywrightMark size={size} className={className} />;
    case "grafana":
      return <GrafanaMark size={size} className={className} />;
    case "zoom":
      return <ZoomMark size={size} className={className} />;
    case "teams":
    case "microsoft-teams":
      return <TeamsMark size={size} className={className} />;
    case "loom":
      return <LoomMark size={size} className={className} />;
    case "youtube":
      return <YouTubeMark size={size} className={className} />;
    case "x":
    case "twitter":
      return <XMark size={size} className={className} />;
    case "anthropic":
      return <AnthropicMark size={size} className={className} />;
    case "claude":
    case "claude-subscription":
      return <ClaudeMark size={size} className={className} />;
    case "openai":
    case "codex":
      return <OpenAIMark size={size} className={className} />;
    case "cursor":
      return <CursorMark size={size} className={className} />;
    case "gemini":
    case "google-gemini":
      return <GeminiMark size={size} className={className} />;
    case "openrouter":
      return <OpenRouterMark size={size} className={className} />;
    case "fal":
    case "voice":
      return <FalMark size={size} className={className} />;
    case "xai":
      return <XAiMark size={size} className={className} />;
    case "wispr":
    case "wispr-flow":
      return <WisprMark size={size} className={className} />;
    default:
      return null;
  }
}
