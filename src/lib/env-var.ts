// A stack environment variable row, shared by .ts modules and the env var editor component.
export interface EnvVar {
	key: string;
	value: string;
	isSecret: boolean;
}
