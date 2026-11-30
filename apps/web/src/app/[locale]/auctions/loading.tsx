// Loading skeleton only on list routes: detail routes must not stream before notFound(),
// otherwise the HTTP status of a missing lot/auction would be 200 instead of 404.
export { default } from "@/components/RouteLoading";
