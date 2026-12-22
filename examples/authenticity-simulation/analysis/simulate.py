# Synthetic example. The values in data/simulated_values.csv were simulated
# for this example and are labelled synthetic.
import random

random.seed(42)
values = [round(random.gauss(100, 15), 2) for _ in range(24)]
