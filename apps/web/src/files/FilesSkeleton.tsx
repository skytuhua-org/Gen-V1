/** Loading placeholder for file list/preview panes: three shimmer bars. */
export function FilesSkeleton() {
	return (
		<div className="files-skeleton" aria-hidden="true">
			<i />
			<i />
			<i />
		</div>
	);
}
