export interface RepositoryCoordinate {
  owner: string;
  name: string;
  fullName: string;
}

export function parseRepositoryUrl(input: string): RepositoryCoordinate {
  const value = input.trim();
  if (!value || /[\s?#]/.test(value)) {
    throw new Error("Paste a GitHub repository URL without query parameters or fragments.");
  }

  let path: string;
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (url.hostname.toLowerCase() !== "github.com" || !["http:", "https:"].includes(url.protocol)) {
      throw new Error("Only github.com repository URLs are supported.");
    }
    path = url.pathname;
  } else if (/^git@github\.com:/i.test(value)) {
    path = value.slice(value.indexOf(":") + 1);
  } else if (/^ssh:\/\/git@github\.com\//i.test(value)) {
    path = value.slice("ssh://git@github.com/".length);
  } else {
    throw new Error("Use an HTTPS or SSH GitHub clone URL.");
  }

  const parts = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "").split("/");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part)) || parts[0] === "." || parts[1] === ".") {
    throw new Error("That URL does not look like a GitHub owner/repository URL.");
  }
  const [owner, name] = parts;
  return { owner, name, fullName: `${owner}/${name}` };
}
