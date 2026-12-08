// Build the scanner container's argv from the configured grype/trivy template,
// substituting {image} with the image reference. Pure and dependency-free so it
// can be unit-tested without the native modules in scanner.ts.
//
// A scanner image argument is a single Docker reference: it carries no whitespace
// or quote characters and never begins with '-'. Rejecting those at the one point
// where {image} is substituted keeps the reference a single argv token (whitespace
// and quotes are the tokenizer's own delimiters), so it cannot become extra scanner
// flags regardless of which caller supplied it.

export function assertScannerImageRef(imageName: string): void {
	if (typeof imageName !== 'string' || imageName.length === 0) {
		throw new Error('Invalid image reference for scanning');
	}
	if (/[\s"']/.test(imageName) || imageName.startsWith('-')) {
		throw new Error('Invalid image reference for scanning');
	}
}

export function parseCliArgs(argsString: string, imageName: string): string[] {
	assertScannerImageRef(imageName);
	// Replace {image} placeholder with actual image name
	const withImage = argsString.replace(/\{image\}/g, imageName);
	// Split by whitespace, respecting quoted strings
	const args: string[] = [];
	let current = '';
	let inQuote = false;
	let quoteChar = '';

	for (const char of withImage) {
		if ((char === '"' || char === "'") && !inQuote) {
			inQuote = true;
			quoteChar = char;
		} else if (char === quoteChar && inQuote) {
			inQuote = false;
			quoteChar = '';
		} else if (char === ' ' && !inQuote) {
			if (current) {
				args.push(current);
				current = '';
			}
		} else {
			current += char;
		}
	}
	if (current) {
		args.push(current);
	}
	return args;
}
