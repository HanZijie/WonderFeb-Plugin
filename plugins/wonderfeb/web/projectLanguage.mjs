import { makeProduct } from '../src/product.mjs'
import { collections } from '../src/product-graph.mjs'
import { tr } from './i18n.mjs'

// Only call this for a new project from a bundled template. Copies and
// imports already contain names chosen by the user and bypass this step.
export function projectFromTemplate(name, template) {
  const product = makeProduct(name, template)
  for (const group of collections) {
    for (const doc of product[group]) {
      doc.name = tr(doc.name)
      for (const instance of doc.instances ?? []) instance.name = tr(instance.name)
      if (group === 'assets') doc.text = tr(doc.text)
    }
  }
  return product
}
