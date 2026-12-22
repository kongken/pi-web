// The extension half's parser, bundled so that installing the package installs nothing else.
import { createParser } from "@openuidev/lang-core";
import spec from "openui-spec";

const parser = createParser(spec.schema, spec.root);
export const reference = spec.reference;
export const parse = (source) => parser.parse(source);
